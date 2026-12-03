"""Exercise the real Pi RPC host with only the advisor and a synthetic provider."""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from threading import Thread
import time

HERE = Path(__file__).resolve().parent
PI = shutil.which("pi")
REF = "advisor-fixture/reviewer"


def until(predicate, seconds=8):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.015)
    raise AssertionError(f"Timed out waiting for {predicate}")


class Host:
    def __init__(self, root, flag=False):
        self.root = root
        self.events = []
        self.request_id = 0
        env = {"PATH": os.environ["PATH"], "HOME": str(root), "TMPDIR": str(root),
               "LANG": "en_US.UTF-8", "PI_CODING_AGENT_DIR": str(root / "agent")}
        args = [PI, "--offline", "--no-extensions", "--no-session", "--mode", "rpc",
                "-e", str(HERE / "fixture.ts"), "-e", str(HERE.parent / "index.ts"),
                "--model", "advisor-fixture/executor"]
        if flag:
            args.extend(["--omp-advisor", REF])
        self.stderr = (root / "stderr.log").open("w+")
        self.p = subprocess.Popen(args, cwd=root, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=self.stderr, text=True)
        self.reader = Thread(target=self.read_events, daemon=True)
        self.reader.start()

    def read_events(self):
        for line in self.p.stdout:
            self.events.append(json.loads(line))

    def write(self, payload):
        self.p.stdin.write(json.dumps(payload) + "\n")
        self.p.stdin.flush()

    def request(self, command, answer=None, picker=None, **payload):
        self.request_id += 1
        request_id = str(self.request_id)
        from_event = len(self.events)
        self.write({"type": command, "id": request_id, **payload})
        if picker is not None:
            options, choice = picker
            dialog = self.event(lambda x: x.get("method") == "select", from_event)
            assert dialog["options"] == options, dialog
            response = {"value": choice} if choice is not None else {"cancelled": True}
            self.write({"type": "extension_ui_response", "id": dialog["id"], **response})
        if answer is not None:
            dialog = self.event(lambda x: x.get("method") == "confirm", from_event)
            assert "No redaction" in json.dumps(dialog) and REF in json.dumps(dialog), dialog
            self.write({"type": "extension_ui_response", "id": dialog["id"], "confirmed": answer})
        response = self.event(lambda x: x.get("type") == "response" and x.get("id") == request_id, from_event)
        assert response["success"], response
        return response.get("data") or {}

    def command(self, args, answer=None, picker=None):
        assert self.request("prompt", message=f"/omp-advisor {args}".strip(), answer=answer, picker=picker)["disposition"] == "handled"

    def prompt(self, text):
        offset = len(self.events)
        assert self.request("prompt", message=text)["disposition"] == "started"
        return offset

    def event(self, predicate, offset=0, seconds=8):
        try:
            return until(lambda: next((x for x in self.events[offset:] if predicate(x)), None), seconds)
        except AssertionError as error:
            raise AssertionError(f"Recent RPC events: {self.events[-8:]}") from error

    def notice(self, text, offset=0, seconds=8):
        return self.event(lambda x: x.get("method") == "notify" and text in x.get("message", ""), offset, seconds)

    def calls(self, model=None, case=None, event="start"):
        path = self.root / "calls.jsonl"
        rows = [json.loads(line) for line in path.read_text().splitlines() if line.endswith("}")] if path.exists() else []
        return [x for x in rows if x["event"] == event and (not model or x["model"] == model)
                and (not case or x["caseId"] == case)]

    def call(self, model, case, turn=None, nth=1, event="start", seconds=8):
        def match():
            rows = [x for x in self.calls(model, case, event) if turn is None or x["turn"] == turn]
            return rows[nth - 1] if len(rows) >= nth else None
        return until(match, seconds)

    def release(self, record):
        (self.root / record["gate"]).touch()

    def end(self, offset):
        self.event(lambda x: x["type"] == "agent_end", offset)

    def notes(self):
        return [x for x in self.request("get_messages")["messages"] if x.get("customType") == "omp-advisor-note"]

    def close(self):
        try:
            self.p.stdin.close()
            assert self.p.wait(timeout=5) == 0
            self.reader.join(2)
            self.stderr.seek(0)
            assert not self.stderr.read().strip(), "Pi emitted stderr on exit"
        finally:
            if self.p.poll() is None:
                self.p.kill()
                self.p.wait()
            self.stderr.close()


@contextmanager
def isolated(flag=False):
    with tempfile.TemporaryDirectory(prefix="pi-omp-advisor-") as tmp:
        host = Host(Path(tmp), flag)
        try:
            yield host
        finally:
            host.close()


def activation():
    with isolated() as pi:
        names = [item["name"] for item in pi.request("get_commands")["commands"]]
        assert names == ["omp-advisor"], names
        pi.command("status")
        pi.notice("is off")
        pi.command("on missing/model")
        pi.notice("Choose an available advisor")
        models = ["advisor-fixture/executor", REF]
        pi.command("", picker=(models, None))
        pi.command("on review", answer=False, picker=([REF], REF))
        pi.end(pi.prompt("CASE=DECLINED no review should run"))
        pi.command("status")
        assert not pi.calls("reviewer")
        pi.command("on", answer=True, picker=(models, REF))
        pi.notice("OMP-style Advisor: advisor-fixture/reviewer (turn)")
        pi.end(pi.prompt("CASE=ACTIVE check this request"))
        pi.call("reviewer", "ACTIVE", event="finish")
        until(pi.notes)
        pi.command("off")
        pi.notice("is off for this session")
        pi.end(pi.prompt("CASE=OFF no review should run"))
        assert not pi.calls("reviewer", "OFF")
        assert not (pi.root / "agent" / "advisor.json").exists()


def delivery_and_disclosure():
    with isolated(flag=True) as pi:
        pi.notice("OMP-style Advisor: advisor-fixture/reviewer (turn)")
        offset = pi.prompt("CASE=MID " + "a" * 1500 + "TRAIL_MUST_NOT_BE_SENT")
        primary = pi.call("executor", "MID", turn=2)
        review = pi.call("reviewer", "MID")
        assert "fixture_probe: success" in review["transcript"]
        assert "PRIVATE_TOOL_ARGUMENT" not in review["transcript"] and "PRIVATE_TOOL_RESULT" not in review["transcript"]
        assert "TRAIL_MUST_NOT_BE_SENT" not in review["transcript"]
        assert "Primary observation 1" in review["transcript"]
        pi.release(review)
        pi.call("reviewer", "MID", event="finish")
        assert pi.request("get_state")["isStreaming"] and not pi.notes()
        pi.release(primary)
        pi.end(offset)
        note = until(pi.notes)[0]
        assert note["display"] and "&lt;/advisory&gt;" in note["content"], note
        followup = pi.call("reviewer", "MID", nth=2)
        assert "omp-advisor-note" not in followup["transcript"], followup
        pi.release(followup)
        pi.call("reviewer", "MID", event="finish", nth=2)
        assert len(pi.notes()) == 1
        pi.command("off")
        pi.end(pi.prompt("CASE=NEXT check prior context"))
        assert "synthetic review boundary" in pi.call("executor", "NEXT")["transcript"]
        assert sum(x["type"] == "agent_start" for x in pi.events) == 2


def coalescing():
    with isolated(flag=True) as pi:
        offset = pi.prompt("CASE=BURST several tool rounds")
        review = pi.call("reviewer", "BURST")
        pi.end(offset)
        assert len(pi.calls("executor", "BURST")) == 4
        assert len(pi.calls("reviewer", "BURST")) == 1
        pi.release(review)
        followup = pi.call("reviewer", "BURST", nth=2)
        assert "Primary observation 4" in followup["transcript"]
        pi.command("off")
        pi.call("reviewer", "BURST", event="aborted")


def final_and_failures():
    with isolated() as pi:
        pi.command("on agent-end", answer=True, picker=(["advisor-fixture/executor", REF], REF))
        offset = pi.prompt("CASE=FINAL final boundary only")
        primary = pi.call("executor", "FINAL", turn=2)
        assert not pi.calls("reviewer", "FINAL")
        pi.release(primary)
        pi.end(offset)
        assert "Primary observation 2" in pi.call("reviewer", "FINAL")["transcript"]
        until(pi.notes)
        for case, warning in [("INVALID", "invalid note"), ("SILENT", None), ("FAIL", "failed or timed out")]:
            offset = pi.prompt(f"CASE={case} reviewer should not emit a note")
            pi.end(offset)
            if warning:
                pi.notice(warning, offset)
            else:
                pi.call("reviewer", case, event="finish")
            assert len(pi.notes()) == 1


def transitions():
    with isolated(flag=True) as pi:
        pi.prompt("CASE=ABORT cancel while primary and reviewer are both active")
        pi.call("executor", "ABORT", turn=2)
        pi.call("reviewer", "ABORT")
        pi.request("abort")
        pi.call("reviewer", "ABORT", event="aborted")
        assert not pi.notes()
        pi.end(pi.prompt("CASE=SWITCH leave a review in flight after the primary ends"))
        pi.call("reviewer", "SWITCH")
        assert pi.request("new_session")["cancelled"] is False
        pi.call("reviewer", "SWITCH", event="aborted")
        offset = len(pi.events)
        pi.command("status")
        pi.notice("is off", offset)
        assert not pi.notes()
        pi.command(f"on {REF}", answer=True)
        pi.end(pi.prompt("CASE=SHUTDOWN close the isolated client with an active provider"))
        pi.call("reviewer", "SHUTDOWN")
    # Host.close also asserts the process exits cleanly with a pending review.


def timeout():
    with isolated(flag=True) as pi:
        offset = pi.prompt("CASE=TIMEOUT hold until the advisor's own deadline")
        pi.end(offset)
        pi.call("reviewer", "TIMEOUT", event="aborted", seconds=28)
        pi.notice("failed or timed out", offset)
        assert not pi.notes()
        pi.end(pi.prompt("CASE=RECOVERY the next review must still run"))
        pi.call("reviewer", "RECOVERY", event="finish")
        until(pi.notes)


def observe_continuation():
    with isolated() as pi:
        pi.command(f"on {REF} agent-end", answer=True)
        pi.end(pi.prompt("CASE=CONTINUE another extension requests a final-boundary continuation"))
        review = pi.call("reviewer", "CONTINUE")
        pi.call("executor", "CONTINUE", turn=2)
        pi.release(review)
        first_was_early = "Primary observation 2" not in review["transcript"]
        if first_was_early:
            second = pi.call("reviewer", "CONTINUE", nth=2)
            assert "Primary observation 2" in second["transcript"]
            pi.release(second)
        pi.event(lambda x: x["type"] == "agent_settled")
        assert len(pi.calls("executor", "CONTINUE")) == 2
        assert len(pi.calls("reviewer", "CONTINUE")) == (2 if first_was_early else 1)
        assert not any(x["type"] == "extension_error" for x in pi.events)
        return first_was_early


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--timeout", action="store_true", help="also exercise the real 25-second deadline")
    args = parser.parse_args()
    for run in [activation, delivery_and_disclosure, coalescing, final_and_failures, transitions] + ([timeout] if args.timeout else []):
        run()
        print(f"PASS {run.__name__}", flush=True)
    gap = observe_continuation()
    print("OBSERVED agent-end continuation:", "early review plus a second final review" if gap else "only the final review")
