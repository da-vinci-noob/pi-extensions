"""Advisor parity checks in an isolated Pi host with synthetic models."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import time

HERE = Path(__file__).resolve().parent
PI = shutil.which("pi")


def until(predicate, seconds=20):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.02)
    raise AssertionError(f"timed out: {predicate}")


class Host:
    def __init__(self, root, watchdog=None, flags=(), session=False):
        self.root = root
        agent = root / "agent"
        agent.mkdir(exist_ok=True)
        if watchdog:
            (agent / "WATCHDOG.yml").write_text(watchdog)
        self.events = []
        self.rid = 0
        env = {"PATH": os.environ["PATH"], "HOME": str(root), "TMPDIR": str(root),
               "LANG": "en_US.UTF-8", "PI_CODING_AGENT_DIR": str(agent)}
        argv = [PI, "--offline", "--no-extensions", *([] if session else ["--no-session"]), "--mode", "rpc",
                "-e", str(HERE / "fixture.ts"), "-e", str(HERE.parent / "index.ts"),
                "--model", "advisor-fixture/executor"]
        argv += list(flags)
        self.stderr = (root / "stderr.log").open("w+")
        self.p = subprocess.Popen(argv, cwd=root, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=self.stderr, text=True)
        threading.Thread(target=self._read, daemon=True).start()

    def _read(self):
        for line in self.p.stdout:
            self.events.append(json.loads(line))

    def write(self, payload):
        self.p.stdin.write(json.dumps(payload) + "\n")
        self.p.stdin.flush()

    def request(self, command, picker=None, **payload):
        self.rid += 1
        rid = str(self.rid)
        offset = len(self.events)
        self.write({"type": command, "id": rid, **payload})
        if picker:
            dialog = self.event(lambda e: e.get("method") == "select", offset)
            self.write({"type": "extension_ui_response", "id": dialog["id"], "value": picker})
        return self.event(lambda e: e.get("type") == "response" and e.get("id") == rid, offset).get("data") or {}

    def event(self, predicate, offset=0, seconds=20):
        return until(lambda: next((e for e in self.events[offset:] if predicate(e)), None), seconds)

    def command(self, args, picker=None):
        self.request("prompt", message=f"/advisor {args}".strip(), picker=picker)

    def prompt(self, text):
        offset = len(self.events)
        assert self.request("prompt", message=text)["disposition"] == "started"
        self.event(lambda e: e["type"] == "agent_settled", offset, 30)
        return offset

    def notes(self):
        return [m for m in self.request("get_messages")["messages"] if m.get("customType") == "advisor-note"]

    def calls(self, model):
        path = self.root / "calls.jsonl"
        if not path.exists():
            return []
        return [row for row in map(json.loads, path.read_text().splitlines()) if row["model"] == model]

    def close(self):
        try:
            self.p.stdin.close()
            code = self.p.wait(timeout=10)
            self.stderr.seek(0)
            stderr = self.stderr.read().strip()
            assert code == 0, f"Pi exited with {code}: {stderr}"
            assert not stderr, stderr
        finally:
            if self.p.poll() is None:
                self.p.kill()
                self.p.wait()
            self.stderr.close()


ROSTER = """instructions: |
  Shared roster guidance.
advisors:
  - name: Fixture reviewer
    model: advisor-fixture/reviewer
    tools: [read]
  - name: Paused reviewer
    enabled: false
    model: advisor-fixture/reviewer
"""


def status_wait(pi, fragment, seconds=40):
    """Poll /advisor status until it reports `fragment`; the only way to observe arming.

    Fire the prompt without awaiting its response: the first queued prompt can settle
    late, and waiting on it would eat the whole budget.
    """
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        offset = len(pi.events)
        pi.rid += 1
        pi.write({"type": "prompt", "id": str(pi.rid), "message": "/advisor status"})
        try:
            msg = pi.event(lambda e: e.get("method") == "notify" and fragment in e.get("message", ""), offset, 5)
        except AssertionError:
            continue
        return msg["message"]
    raise AssertionError(f"status never reported {fragment!r}")


def run(name, body, flags=(), roster=ROSTER, session=False):
    with tempfile.TemporaryDirectory(prefix="pi-advisor-") as tmp:
        (Path(tmp) / "note.txt").write_text("fixture note\n")
        host = Host(Path(tmp), roster, flags=flags, session=session)
        try:
            body(host)
        finally:
            host.close()
    print(f"PASS {name}", flush=True)


def concern_steers_and_uses_tools(pi):
    offset = len(pi.events)
    pi.request("prompt", message="/check-advisor-card")
    pi.event(lambda e: e.get("method") == "notify" and e.get("message") == "Advisor card passed", offset)
    pi.command("on")
    pi.prompt("SCENARIO=CONCERN review this change")
    note = until(lambda: pi.notes() or None)[0]
    assert 'severity="concern"' in note["content"] and "Guard the queue" in note["content"], note
    reviewer = pi.calls("reviewer")
    assert reviewer[0]["step"] == 0 and reviewer[-1]["step"] >= 2, reviewer
    # A concern is steered, so the watched agent runs once more...
    assert len(pi.calls("executor")) == 2, pi.calls("executor")
    # ...but that advisor-woken turn must not schedule another review.
    time.sleep(2)
    assert len(pi.calls("executor")) == 2, "an advisor-woken turn triggered another review cascade"
    assert [r for r in reviewer if "Shared roster guidance" in r["system"]], "roster instructions reached the reviewer"
    # The reviewer's own tool output and session never enter the watched transcript.
    messages = pi.request("get_messages")["messages"]
    kinds = [m.get("customType") or m.get("role") for m in messages]
    assert kinds.count("advisor-note") == 1, kinds
    assert all(kind in {"system", "user", "assistant", "toolResult", "advisor-note"} for kind in kinds), kinds
    assert "fixture note" not in json.dumps(messages), "reviewer tool output leaked into the main transcript"


def nit_does_not_wake_agent(pi):
    pi.command("on")
    pi.prompt("SCENARIO=NIT review this change")
    note = until(lambda: pi.notes() or None)[0]
    assert 'severity="nit"' in note["content"], note
    assert len(pi.calls("executor")) == 1, pi.calls("executor")


def provider_failure_warns(pi):
    status_wait(pi, "reviews 0")
    offset = pi.prompt("SCENARIO=FAIL review this change")
    notice = pi.event(lambda e: e.get("method") == "notify" and "review failed" in e.get("message", ""), offset)
    assert notice["notifyType"] == "warning" and "synthetic failure" in notice["message"], notice
    assert len(pi.calls("reviewer")) == 2 and not pi.notes()
    assert "reviews 0" in status_wait(pi, "reviews ")


def review_finishing_after_replacement_is_ignored(pi):
    status_wait(pi, "reviews 0")
    pi.prompt("SCENARIO=LATE start a review before replacing this session")
    until(lambda: any(row["step"] == 2 for row in pi.calls("reviewer")))
    assert not pi.request("new_session")["cancelled"]
    offset = len(pi.events)
    (pi.root / "release-review").touch()
    until((pi.root / "review-finished").exists)
    assert not pi.notes()
    assert not any(e.get("method") == "notify" and "review failed" in e.get("message", "")
                   for e in pi.events[offset:])


def duplicate_advice_is_rejected(pi):
    pi.command("on")
    pi.prompt("SCENARIO=DUPLICATE review this change")
    until(lambda: pi.notes() or None)
    assert len(pi.notes()) == 1, "duplicate note reached the transcript"
    reviewer = pi.calls("reviewer")
    assert max(row["step"] for row in reviewer) >= 3, "the second advise call never ran"
    time.sleep(1)
    assert len(pi.notes()) == 1, "duplicate note was delivered twice"


def paused_entry_is_skipped(pi):
    pi.command("on")
    time.sleep(0.5)
    pi.command("status")
    status = pi.event(lambda e: e.get("method") == "notify" and "Fixture reviewer" in e.get("message", ""))
    assert "Paused reviewer" not in status["message"], status


def flag_arms_at_startup(pi):
    # --advisor=<model> arms without any command, before the first prompt, and the
    # CLI model overrides the roster's (reviewer2 is only reachable through the flag).
    status = status_wait(pi, "reviews ")
    assert "Fixture reviewer" in status, status
    pi.prompt("SCENARIO=NIT reviewed with no /advisor on")
    note = until(lambda: pi.notes() or None)[0]
    assert 'severity="nit"' in note["content"], note
    assert len(pi.calls("executor")) == 1, pi.calls("executor")
    assert pi.calls("reviewer2"), "the --advisor model did not review"
    assert not pi.calls("reviewer"), "roster model ran despite the CLI override"


def roster_alone_arms(pi):
    # A WATCHDOG.yml is the opt-in; this host has no flag and sends no /advisor on.
    status = status_wait(pi, "reviews ")
    assert "Fixture reviewer" in status, status
    pi.prompt("SCENARIO=NIT reviewed from WATCHDOG.yml alone")
    assert until(lambda: pi.notes() or None), "roster did not review the first prompt"


def roster_rearms_after_new_session(pi):
    # /new replaces the runtime; the roster alone must still arm the new session.
    status_wait(pi, "reviews ")
    assert not pi.request("new_session")["cancelled"]
    status_wait(pi, "reviews ")
    pi.prompt("SCENARIO=NIT reviewed after /new")
    assert until(lambda: pi.notes() or None), "roster did not re-arm in the new session"


def off_without_roster_or_flag(pi):
    # Negative control: neither opt-in present, so nothing may review or arm.
    status_wait(pi, "Advisor is off")
    pi.prompt("SCENARIO=NIT nobody is watching")
    time.sleep(1)
    assert not pi.notes(), pi.notes()


def sync_backlog_strict_waits(pi):
    pi.command("on")
    offset = len(pi.events)
    assert pi.request("prompt", message="SCENARIO=LATE wait for the final review")["disposition"] == "started"
    until(lambda: any(row["step"] == 2 for row in pi.calls("reviewer")))
    time.sleep(0.5)
    assert not any(e.get("type") == "agent_settled" for e in pi.events[offset:]), \
        "the primary settled while a strict reviewer was still running"
    (pi.root / "release-review").touch()
    pi.event(lambda e: e["type"] == "agent_settled", offset, 30)
    note = until(lambda: pi.notes() or None)[0]
    assert 'severity="concern"' in note["content"], note


def fallback_model_reviews(pi):
    pi.command("on")
    offset = len(pi.events)
    pi.prompt("SCENARIO=FAILPRIMARY review with a fallback model")
    note = until(lambda: pi.notes() or None)[0]
    assert "Guard the queue" in note["content"], note
    assert pi.calls("reviewer") and pi.calls("reviewer2"), "fallback model did not run"
    assert not any(e.get("method") == "notify" and "review failed" in e.get("message", "")
                   for e in pi.events[offset:]), "failure was reported despite a working fallback"


def transcript_and_cost_are_recorded(pi):
    pi.command("on")
    pi.prompt("SCENARIO=NIT record the review")
    until(lambda: pi.notes() or None)
    files = list(pi.root.rglob("advisor/*.jsonl"))
    assert len(files) == 1, files
    rows = [json.loads(line) for line in files[0].read_text().splitlines() if line.strip()]
    assert any(row["type"] == "message" and row["message"]["role"] == "assistant" for row in rows), rows
    status = status_wait(pi, "reviews 1")
    assert "$" in status, status


STRICT_ROSTER = """syncBacklog: strict
advisors:
  - name: Fixture reviewer
    model: advisor-fixture/reviewer
    tools: [read]
"""

FALLBACK_ROSTER = """advisors:
  - name: Fixture reviewer
    model: advisor-fixture/reviewer
    fallbacks: [advisor-fixture/reviewer2]
    tools: [read]
"""


if __name__ == "__main__":
    for name, body, options in [
        ("concern steers + reviewer tools", concern_steers_and_uses_tools, {}),
        ("nit rides the boundary", nit_does_not_wake_agent, {}),
        ("provider failure warns after retry", provider_failure_warns, {}),
        ("late review is ignored after session replacement", review_finishing_after_replacement_is_ignored, {}),
        ("duplicate advice rejected", duplicate_advice_is_rejected, {}),
        ("paused roster entry skipped", paused_entry_is_skipped, {}),
        ("--advisor=<model> arms at startup", flag_arms_at_startup,
         {"flags": ["--advisor=advisor-fixture/reviewer2"]}),
        ("WATCHDOG.yml alone arms", roster_alone_arms, {}),
        ("WATCHDOG.yml re-arms after /new", roster_rearms_after_new_session, {}),
        ("no roster or flag stays off", off_without_roster_or_flag, {"roster": None}),
        ("syncBacklog strict holds the primary", sync_backlog_strict_waits, {"roster": STRICT_ROSTER}),
        ("fallback model reviews", fallback_model_reviews, {"roster": FALLBACK_ROSTER}),
        ("transcript and cost recorded", transcript_and_cost_are_recorded, {"roster": ROSTER, "session": True}),
    ]:
        run(name, body, **options)
