"""Test the real Pi command and Git snapshot probes without a model request."""

import json
import shutil
import stat
import subprocess
import tempfile
from pathlib import Path
from threading import Timer

EXTENSION = Path(__file__).with_name("index.ts").resolve()


def command(cwd, guard, args=""):
    request = {"type": "prompt", "id": "flow", "message": f"/repo-flow {args}"}
    with subprocess.Popen(
        ["pi", "--no-session", "--no-extensions", "-e", str(EXTENSION), "-e", str(guard), "--mode", "rpc"],
        cwd=cwd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
    ) as pi:
        deadline = Timer(20, pi.kill)
        deadline.start()
        try:
            pi.stdin.write(json.dumps(request) + "\n")
            pi.stdin.flush()
            handled, notification = False, None
            for line in pi.stdout:
                event = json.loads(line)
                if event.get("method") == "notify":
                    notification = event["message"]
                if event.get("id") == "flow":
                    assert event["success"] and event["data"]["disposition"] == "handled", event
                    handled = True
                if handled and notification:
                    pi.stdin.close()
                    pi.stdout.read()
                    assert pi.wait() == 0, "Pi did not exit cleanly"
                    return notification
            raise AssertionError("Pi did not handle /repo-flow and report its request or error")
        finally:
            deadline.cancel()
            if pi.poll() is None:
                pi.kill()


def probe(cwd, guard, args=""):
    message = command(cwd, guard, args)
    assert message.startswith("CAPTURE:"), message
    body, metadata = message.removeprefix("CAPTURE:").rsplit("\n", 1)
    details = json.loads(metadata)
    output = Path(details["outputDir"])
    try:
        assert stat.S_IMODE(output.stat().st_mode) == 0o700
        assert not output.is_relative_to(Path(details["repo"]))
        assert Path(details["skillFile"]).is_file()
        assert "architecture.html" in body and "flow.html" in body
        assert "verify_geometry.py" in body and "verify-architecture-delta.py" in body
        assert "PRIVATE_FIXTURE_FILE_CONTENT" not in message and "additional π file.js" not in message
        return details
    finally:
        shutil.rmtree(output)


def git(cwd, *args):
    return subprocess.check_output(["git", *args], cwd=cwd, text=True).strip()


def main():
    with tempfile.TemporaryDirectory(prefix="repo-flow-test-") as tmp:
        tmp = Path(tmp)
        guard = tmp / "guard.ts"
        guard.write_text('''export default function (pi) {
  pi.on("input", (event, ctx) => {
    if (event.source === "extension") ctx.ui.notify("CAPTURE:" + event.text, "info");
    return { action: "handled" };
  });
}''')
        repo = tmp / "repo with spaces"
        repo.mkdir()
        assert "/repo-flow needs a Git working tree" in command(repo, guard)
        git(repo, "init", "-q")
        initial = probe(repo, guard)
        assert initial["baseline"] is None and initial["hasUncommittedChanges"] is False
        src = repo / "src"
        src.mkdir()
        entry = src / "main.js"
        entry.write_text("console.log('base')\n")
        git(repo, "add", ".")
        git(repo, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
            "-c", "commit.gpgsign=false", "commit", "-qm", "base")
        head = git(repo, "rev-parse", "HEAD")
        git(repo, "switch", "-q", "--detach", head)
        clean = probe(src, guard)
        assert clean["baseline"] == head and clean["hasUncommittedChanges"] is False
        assert clean["allowDefaultStyleForThisRun"] is False
        (src / "additional π file.js").write_text("PRIVATE_FIXTURE_FILE_CONTENT")
        index = repo / ".git/index"
        before = (index.read_bytes(), index.stat().st_mtime_ns)
        dirty = probe(src, guard, "--default-style request authentication")
        assert dirty["repo"] == str(repo.resolve()) and dirty["baseline"] == head
        assert dirty["hasUncommittedChanges"] is True
        assert dirty["focus"] == "request authentication" and dirty["allowDefaultStyleForThisRun"] is True
        assert (index.read_bytes(), index.stat().st_mtime_ns) == before
    print("Pi repo-flow smoke test passed (no model called)")


if __name__ == "__main__":
    main()
