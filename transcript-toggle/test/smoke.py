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


def smoke(key='\x0f', keybinding=None):
    with TemporaryDirectory() as home:
        agent = Path(home) / 'agent'
        agent.mkdir()
        settings = agent / 'settings.json'
        settings.write_text(json.dumps({'theme': 'dark', 'quietStartup': True, 'tuiMode': 'fullscreen', 'hideThinkingBlock': True}))
        if keybinding:
            (agent / 'keybindings.json').write_text(json.dumps({'app.tools.expand': keybinding}))
        pi = pexpect.spawn('pi', [
            '--offline', '--no-extensions', '--no-session', '-e', str(fixture),
            '-e', str(extension), '--model', 'offline-thinking/fixture', 'Run the offline fixture',
        ], cwd=home, env={'HOME': home, 'PI_CODING_AGENT_DIR': str(agent), 'PATH': os.environ['PATH'],
                          'TERM': 'xterm-256color', 'LANG': 'en_US.UTF-8'}, dimensions=(42, 100), encoding='utf-8')
        screen = pyte.Screen(100, 42)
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
            pi.send('\x15')
            wait(excludes=('CLICK_PROBE',))

        def command(mode, label):
            pi.send(f'/thinking-blocks {mode}\r')
            wait((f'Thinking blocks: {label}',))

        def thought_visible():
            wait(('FIXTURE_THOUGHT',), ('Thinking...',))

        def thought_hidden():
            wait(('Thinking...',), ('FIXTURE_THOUGHT',))

        def tools_expanded():
            wait(('\nFIXTURE_TOOL_02\n', '\nFIXTURE_TOOL_12\n'))

        def tools_collapsed():
            wait(excludes=('\nFIXTURE_TOOL_02\n',))

        try:
            # Default mode is always expanded, independent of the saved Pi setting and tool output.
            wait(('FIXTURE_ANSWER', 'FIXTURE_THOUGHT'), ('Thinking...', '\nFIXTURE_TOOL_02\n'))
            pi.send('/thinking-blocks ')
            wait(('Always expanded', 'Always collapsed', 'Click to toggle', 'Sync with tool output'))
            pi.send('\x1b')
            wait(excludes=('Always collapsed',))
            click('FIXTURE_THOUGHT')
            thought_visible()
            pi.send(key)
            tools_expanded()
            thought_visible()
            pi.send(key)
            tools_collapsed()
            thought_visible()

            command('collapsed', 'Always collapsed')
            thought_hidden()
            click('Thinking...')
            thought_hidden()
            pi.send(key)
            tools_expanded()
            thought_hidden()
            pi.send('/reload\r')
            wait(('Reloaded',))
            thought_hidden()
            tools_expanded()
            pi.send(key)
            tools_collapsed()

            command('expanded', 'Always expanded')
            thought_visible()
            tools_collapsed()

            command('click', 'Click to toggle')
            thought_hidden()
            click('Thinking...')
            thought_visible()
            click('FIXTURE_THOUGHT')
            thought_hidden()
            click('Thinking...')
            thought_visible()
            pi.send(key)
            tools_expanded()
            thought_visible()
            click('FIXTURE_THOUGHT')
            thought_hidden()

            command('sync', 'Sync with tool output (Ctrl+O)')
            # Tools are expanded here, so sync should expand thinking too.
            thought_visible()
            tools_expanded()
            click('FIXTURE_THOUGHT')
            thought_visible()
            pi.send(key)
            thought_hidden()
            tools_collapsed()
            pi.send(key)
            thought_visible()
            tools_expanded()
            pi.send(key)
            thought_hidden()
            tools_collapsed()

            assert json.loads(settings.read_text())['hideThinkingBlock'] is True
            print(f'Passed on Pi {subprocess.run(["pi", "--version"], capture_output=True, text=True, check=True).stdout.strip()}: '
                  f'{keybinding or "ctrl+o"} and all thinking modes')
        finally:
            pi.close(force=True)


smoke()
smoke('\x05', 'ctrl+e')
