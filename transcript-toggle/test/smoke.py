"""Offline fullscreen smoke test for a stock Pi installation on PATH."""
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

import pexpect
import pyte

fixture = Path(__file__).with_name('fixture.ts').resolve()
extension = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else fixture.parent.parent / 'index.ts'


def smoke(initial_hidden, key='\x0f', keybinding=None):
    with TemporaryDirectory() as home:
        agent = Path(home) / 'agent'
        agent.mkdir()
        settings = agent / 'settings.json'
        settings.write_text(json.dumps({'theme': 'dark', 'quietStartup': True, 'tuiMode': 'fullscreen', 'hideThinkingBlock': initial_hidden}))
        if keybinding:
            (agent / 'keybindings.json').write_text(json.dumps({'app.tools.expand': keybinding}))
        pi = pexpect.spawn('pi', [
            '--offline', '--no-extensions', '--no-session', '-e', str(fixture),
            '-e', str(extension), '--model', 'offline-thinking/fixture', 'Run the offline fixture',
        ], cwd=home, env={'HOME': home, 'PI_CODING_AGENT_DIR': str(agent), 'PATH': os.environ['PATH'],
                          'TERM': 'xterm-256color', 'LANG': 'en_US.UTF-8'}, dimensions=(38, 100), encoding='utf-8')
        screen = pyte.Screen(100, 38)
        stream = pyte.Stream(screen)

        def view():
            return '\n'.join(line.strip() for line in screen.display)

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
            raise AssertionError(f'Expected {includes!r} and not {excludes!r}:\n{view()}')

        def click(label):
            y, row = next((i, row) for i, row in enumerate(screen.display, 1) if label in row)
            x = row.index(label) + 1
            # The editor echo confirms that Pi processed the preceding click.
            pi.send(f'\x1b[<0;{x};{y}M\x1b[<0;{x};{y}mCLICK_PROBE')
            wait(('CLICK_PROBE',))
            assert label in view(), view()
            pi.send('\x15')
            wait(excludes=('CLICK_PROBE',))

        def expanded():
            wait(('FIXTURE_THOUGHT', '\nFIXTURE_TOOL_02\n'), ('Thinking...',))

        def collapsed():
            wait(('Thinking...', 'FIXTURE_ANSWER'), ('FIXTURE_THOUGHT', '\nFIXTURE_TOOL_02\n'))

        try:
            label = 'Thinking...' if initial_hidden else 'FIXTURE_THOUGHT'
            wait(('FIXTURE_ANSWER', label), ('\nFIXTURE_TOOL_02\n',))
            click(label)
            pi.send(key)
            expanded()
            click('FIXTURE_THOUGHT')
            if not initial_hidden:
                pi.send(key)
                collapsed()
            pi.send('/reload\r')
            wait(('Reloaded',))
            (expanded if initial_hidden else collapsed)()
            click('FIXTURE_THOUGHT' if initial_hidden else 'Thinking...')
            pi.send(key)
            (collapsed if initial_hidden else expanded)()
            assert json.loads(settings.read_text())['hideThinkingBlock'] is initial_hidden
            print(f'Passed on Pi {subprocess.run(["pi", "--version"], capture_output=True, text=True, check=True).stdout.strip()}: '
                  f'{keybinding or "ctrl+o"}, clicks, and reload')
        finally:
            pi.close(force=True)


smoke(True)
smoke(False, '\x05', 'ctrl+e')
