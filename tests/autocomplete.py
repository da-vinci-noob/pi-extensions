"""Offline check that slash commands show their argument completions in Pi."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

import pexpect
import pyte

repo = Path(__file__).resolve().parent.parent
extensions = [
    repo / "transcript-toggle/test/fixture.ts",
    repo / "transcript-toggle/index.ts",
    repo / "advisor/index.ts",
    repo / "better-rewind/index.ts",
    repo / "extended-context/index.ts",
]
cases = [
    ("/thinking-blocks ", ["Always expanded", "Always collapsed", "Click to toggle", "Sync with tool output (Ctrl+O)"]),
    ("/advisor ", ["Enable advisor", "Disable advisor", "Show status", "Copy status", "Preview finding card"]),
    ("/rewind ", ["Return to the previous session"]),
    ("/extended-context ", ["Enable extended context", "Disable extended context", "Show current status", "Refresh public context limits"]),
    ("/extended-context ON", ["Enable extended context"], ["Disable extended context", "Show current status", "Refresh public context limits"]),
]

with tempfile.TemporaryDirectory(prefix="pi-autocomplete-") as home:
    agent = Path(home) / "agent"
    agent.mkdir()
    (agent / "settings.json").write_text(json.dumps({"theme": "dark", "quietStartup": True, "tuiMode": "fullscreen"}))
    pi = pexpect.spawn("pi", [
        "--offline", "--no-extensions", "--no-session", "--model", "offline-thinking/fixture",
        *[arg for extension in extensions for arg in ("-e", str(extension))], "Run the offline fixture",
    ], cwd=home, env={"HOME": home, "PI_CODING_AGENT_DIR": str(agent), "PATH": os.environ["PATH"],
                      "TERM": "xterm-256color", "LANG": "en_US.UTF-8"}, dimensions=(42, 100), encoding="utf-8")
    screen = pyte.Screen(100, 42)
    stream = pyte.Stream(screen)

    def view():
        return "\n".join(line.strip() for line in screen.display)

    def wait(includes=(), excludes=()):
        deadline = time.monotonic() + 30
        while True:
            frame = view()
            if all(x in frame for x in includes) and all(x not in frame for x in excludes):
                return
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            try:
                stream.feed(pi.read_nonblocking(65536, timeout=remaining))
            except (pexpect.TIMEOUT, pexpect.EOF):
                break
        raise AssertionError(f"Expected {includes!r} and not {excludes!r}:\n{view()}")

    try:
        wait(("FIXTURE_ANSWER",))
        for case in cases:
            text, present, *excluded = case
            pi.send(text)
            wait(tuple(present), tuple(excluded[0] if excluded else ()))
            pi.send("\x1b")
            wait(excludes=tuple(present))
            pi.send("\x15")
            wait(excludes=(text.rstrip(),))
        version = subprocess.run(["pi", "--version"], capture_output=True, text=True, check=True).stdout.strip()
        print(f"Passed command completions on Pi {version}")
    finally:
        pi.close(force=True)
