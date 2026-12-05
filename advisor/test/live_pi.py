"""Live, isolated Advisor check: real provider, real model, temporary Pi home.

Copies the user's credentials into a private temp agent dir so the real Pi host
can reach the provider, then verifies that /advisor runs a real nested review.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import threading
import time

HOME = Path.home()
HERE = Path(__file__).resolve().parent
PRIMARY = os.environ.get("LIVE_PRIMARY", "opencode-go/deepseek-v4.1-flash")
ADVISOR = os.environ.get("LIVE_ADVISOR", "opencode-go/gpt-6-luna")


def until(predicate, seconds):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.5)
    return None


def main():
    with tempfile.TemporaryDirectory(prefix="pi-advisor-live-") as tmp:
        root = Path(tmp)
        agent = root / "agent"
        agent.mkdir()
        shutil.copy2(HOME / ".pi/agent/auth.json", agent / "auth.json")
        os.chmod(agent / "auth.json", 0o600)
        # Credentials and catalog only; settings.json would pull in installed packages.
        source = HOME / ".pi/agent/models.json"
        if source.exists():
            shutil.copy2(source, agent / "models.json")
        (agent / "WATCHDOG.yml").write_text(f"""instructions: |
  Live test reviewer. Be silent unless something is clearly wrong.
advisors:
  - name: Live
    model: {ADVISOR}
    tools: [read]
""")
        (root / "note.txt").write_text("The release train leaves on Friday at 09:00.\n")

        env = {"PATH": os.environ["PATH"], "HOME": str(root), "TMPDIR": str(root),
               "LANG": "en_US.UTF-8", "PI_CODING_AGENT_DIR": str(agent)}
        argv = [shutil.which("pi"), "--no-session", "--no-extensions", "--mode", "rpc",
                "-e", str(HERE.parent / "index.ts"), "--model", PRIMARY]
        events = []
        errors = []
        proc = subprocess.Popen(argv, cwd=root, env=env, stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

        def pump():
            for line in proc.stdout:
                event = json.loads(line)
                events.append(event)
                if event.get("type") == "extension_error" or event.get("method") == "notifyError":
                    errors.append(event)
        threading.Thread(target=pump, daemon=True).start()

        rid = 0

        def send(command, **payload):
            nonlocal rid
            rid += 1
            proc.stdin.write(json.dumps({"type": command, "id": str(rid), **payload}) + "\n")
            proc.stdin.flush()
            return until(lambda: next((e for e in events if e.get("type") == "response" and e.get("id") == str(rid)), None), 30)

        def notice(fragment, since, seconds=120):
            return until(lambda: next((e.get("message") for e in events[since:]
                                       if e.get("method") == "notify" and fragment in e.get("message", "")), None), seconds)

        try:
            start = len(events)
            assert send("prompt", message="/advisor on")["success"]
            assert notice("Advisor on", start, 60), errors or events[-5:]

            start = len(events)
            assert send("prompt", message="Read note.txt and state in one sentence when the train leaves.")["success"]
            assert until(lambda: next((e for e in events if e.get("type") == "agent_settled"), None), 180), "primary never settled"
            assert not notice("review failed", start, 3), errors or events[-5:]

            start = len(events)
            assert send("prompt", message="/advisor status")["success"]
            status = notice("reviews ", start, 60)
            assert status, errors or events[-5:]
            print(status)
            reviews = int(status.split("reviews ")[1].split(")")[0])
            assert reviews >= 1, status
            assert "reviewing" not in status, status
            failures = [e for e in errors]
            assert not failures, failures
            # Main context isolation: the reviewer's own session must not leak into it.
            messages = send("get_messages")["data"]["messages"]
            kinds = [m.get("customType") or m.get("role") for m in messages]
            assert all(kind in {"system", "user", "assistant", "toolResult", "advisor-note"} for kind in kinds), kinds
            assert kinds.count("advisor-note") <= 1, kinds
            print("LIVE PASS:", PRIMARY, "watched by", ADVISOR)
        finally:
            try:
                proc.stdin.close()
            except Exception:
                pass
            try:
                assert proc.wait(timeout=20) == 0
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
                stderr = proc.stderr.read()
                print("stderr:", stderr[-800:] or "(empty)")


if __name__ == "__main__":
    main()
