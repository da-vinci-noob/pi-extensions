"""Check live Advisor model search in Pi's terminal with synthetic models."""
import fcntl
import os
from pathlib import Path
import pty
import select
import shutil
import struct
import subprocess
import tempfile
import termios
import time

HERE = Path(__file__).resolve().parent


def run(root):
    env = {"PATH": os.environ["PATH"], "HOME": str(root), "TMPDIR": str(root),
           "LANG": "en_US.UTF-8", "TERM": "xterm-256color", "PI_CODING_AGENT_DIR": str(root / "agent")}
    argv = [shutil.which("pi"), "--offline", "--no-extensions", "--no-session",
            "-e", str(HERE / "fixture.ts"), "-e", str(HERE.parent / "index.ts"),
            "--model", "advisor-fixture/executor"]
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 38, 75, 0, 0))
    with subprocess.Popen(argv, cwd=root, env=env, stdin=slave, stdout=slave, stderr=slave) as pi:
        os.close(slave)
        output = bytearray()

        def expect(text):
            wanted = text.encode()
            deadline = time.monotonic() + 8
            while wanted not in output and time.monotonic() < deadline and pi.poll() is None:
                if select.select([master], [], [], 0.1)[0]:
                    output.extend(os.read(master, 8192))
            assert wanted in output, (text, bytes(output[-3000:]))
            del output[:output.index(wanted) + len(wanted)]

        def send(text):
            os.write(master, text)

        try:
            expect("omp-advisor")
            send(b"/omp-advisor\r")
            expect("Choose an Advisor model")
            expect("Search:")
            expect("advisor-fixture/reviewer")
            send(b"zznomodel\r")
            expect("No matching models")
            send(b"\x15rvwr")
            expect("advisor-fixture/reviewer")
            send(b"\r")
            expect("Enable passive review with advisor-fixture/reviewer")
            send(b"\r")
            expect("OMP-style Advisor: advisor-fixture/reviewer")
            send(b"CASE=MODELSEARCH verify the selected reviewer\r")
            expect("Check the synthetic review boundary")
            send(b"\x04")
            assert pi.wait(timeout=5) == 0
        finally:
            if pi.poll() is None:
                pi.kill()
                pi.wait()
            os.close(master)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="pi-advisor-search-") as temp:
        run(Path(temp))
    print("PASS interactive Pi: no matches, edited fuzzy query, selection, consent, review")
