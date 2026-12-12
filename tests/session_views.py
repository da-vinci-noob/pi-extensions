"""Offline PTY smoke tests for session navigation and model extensions (macOS/Linux)."""
import errno
import fcntl
import json
import os
import pathlib
import pty
import re
import select
import shutil
import struct
import subprocess
import tempfile
import termios
import time

repo = pathlib.Path(__file__).resolve().parent.parent
ansi = re.compile(rb'\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)')

def smoke(rows, cols):
    with tempfile.TemporaryDirectory(prefix='pi-session-views-') as tmp:
        root = pathlib.Path(tmp).resolve()
        agent = root / 'agent'; agent.mkdir()
        project = root / 'project'; project.mkdir()
        sessions = root / 'sessions'; sessions.mkdir()
        (agent / 'keybindings.json').write_text(json.dumps({'app.session.resume': 'ctrl+g'}))
        (agent / 'settings.json').write_text(json.dumps({'theme': 'dark', 'quietStartup': True}))
        profile = agent / 'model-agents' / 'advisor-fixture' / 'executor'
        profile.mkdir(parents=True)
        (profile / 'AGENTS.md').write_text('Synthetic model guidance.\n')
        (agent / 'AGENTS.md').write_text('Default agent guidance.\n')
        timestamp = '2026-02-01T01:02:03.000Z'
        prefix = '2026-02-01T01-02-03-000Z_'
        identifiers = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']
        files = []
        for i, title in enumerate(['Current Test Session', 'Backup Test Session']):
            file = sessions / (prefix + identifiers[i] + '.jsonl'); files.append(file)
            def msg(id_, parent, role, text):
                answer = {'role': role, 'content': [{'type': 'text', 'text': text}], 'timestamp': 1775000000000}
                if role == 'assistant':
                    answer.update({'provider':'advisor-fixture','model':'executor','api':'openai-completions','stopReason':'stop','usage':{'input':1,'output':1,'cacheRead':0,'cacheWrite':0,'totalTokens':2,'cost':{'input':0,'output':0,'cacheRead':0,'cacheWrite':0,'total':0}}})
                return {'type':'message','id':id_,'parentId':parent,'timestamp':timestamp,'message':answer}
            reply = msg('abcdef03', 'abcdef02', 'assistant', f'First answer {i}')
            reply['message']['stopReason'] = 'toolUse'
            reply['message']['content'].append({'type': 'toolCall', 'id': 'recorded_read', 'name': 'read', 'arguments': {'path': 'fixture.txt'}})
            result = msg('abcdef06', 'abcdef03', 'toolResult', 'Recorded tool result')
            result['message'].update(toolCallId='recorded_read', toolName='read', isError=False)
            file.write_text('\n'.join(map(json.dumps, [
                {'type': 'session', 'version': 3, 'id': identifiers[i], 'cwd': str(project), 'timestamp': timestamp},
                {'type': 'session_info', 'id': 'abcdef01', 'parentId': None, 'timestamp': timestamp, 'name': title},
                msg('abcdef02', 'abcdef01', 'user', f'First prompt {i}'),
                reply,
                result,
                msg('abcdef04', 'abcdef06', 'user', f'Second prompt {i}'),
                msg('abcdef05', 'abcdef04', 'assistant', f'Last answer {i}'),
            ])) + '\n')
        original = [x for x in map(json.loads, files[1].read_text().splitlines()) if x['type'] == 'message']
        master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
        env = dict(PATH=os.environ['PATH'], HOME=tmp, TMPDIR=tmp, PI_CODING_AGENT_DIR=str(agent), TERM='xterm-256color', LANG='en_US.UTF-8', PI_OFFLINE='1')
        p = subprocess.Popen([shutil.which('pi'), '--offline', '--no-extensions', '--session-dir', str(sessions), '--session', str(files[0]), '--model', 'advisor-fixture/executor', *sum([['-e', str(repo / f)] for f in ('advisor/test/fixture.ts','better-resume/index.ts','better-rewind/index.ts','prompt-history/index.ts','session-line/index.ts','model-agents/index.ts','model-picker-prices/index.ts')],[])], stdin=slave, stdout=slave, stderr=slave, env=env, cwd=project)
        os.close(slave)
        output = bytearray()
        def wait_for(*parts, seconds=12):
            deadline = time.monotonic() + seconds
            while not all(s.encode() in ansi.sub(b'', output) for s in parts):
                if time.monotonic() > deadline:
                    raise AssertionError((parts, ansi.sub(b'', output[-4200:]).decode('utf-8','replace')))
                if select.select([master], [], [], .03)[0]:
                    try: output.extend(os.read(master, 65536))
                    except OSError as e:
                        if e.errno != errno.EIO: raise
                        raise AssertionError((parts, p.poll(), ansi.sub(b'', output[-4200:]).decode('utf-8','replace')))
        def send(data):
            output.clear()
            os.write(master, data)
        try:
            wait_for('Last answer 0', 'executor [off]')
            send(b'\x12')
            wait_for('Prompt history · all sessions', 'Second prompt 1')
            send(b'second 1')
            wait_for('1/4', 'Second prompt 1')
            send(b'\r')
            wait_for('Second prompt 1')
            assert 'Prompt history · all sessions' not in ansi.sub(b'', output).decode('utf-8', 'replace')
            send(b'\x15/resume\r')
            wait_for('Resume · This project', 'Backup Test Session', 'Last prompt: Second prompt 1', 'Last message: Assistant: Last answer 1')
            send(b'\x1b')
            time.sleep(.2)
            send(b'\x07')
            wait_for('Resume · This project', 'Backup Test Session')
            send(b'\x1b'); time.sleep(.2)
            send(b'/resume --native\r')
            wait_for('Threaded', 'Current Folder')
            send(b'\x1b'); time.sleep(.2)
            send(b'/resume --id 2222\r')
            wait_for('Last answer 1')
            send(b'\x1b')
            time.sleep(.14)
            os.write(master, b'\x1b')
            wait_for('Rewind', 'Second prompt 1')
            send(b'\x1b[D')
            time.sleep(.15)
            os.write(master, b'\r')
            wait_for('Forked to new session', 'Second prompt 1')
            assert [x for x in map(json.loads, files[1].read_text().splitlines()) if x['type'] == 'message'] == original
            branch, = set(sessions.glob('*.jsonl')) - set(files)
            messages = [x['message'] for x in map(json.loads, branch.read_text().splitlines()) if x['type'] == 'message']
            assert [m['role'] for m in messages] == ['user', 'assistant', 'toolResult']
            assert messages[-1]['toolCallId'] == 'recorded_read'
            send(b'\x15'); time.sleep(.1); os.write(master,b'/rewind undo\r')
            wait_for('Resumed session', 'Last answer 1')
            assert not (project / 'calls.jsonl').exists()
            assert 'Extension issues' not in ansi.sub(b'', output).decode('utf-8', 'replace')
            if cols >= 100:
                send(b'/model\r')
                wait_for('executor', '$2/10', '$2 in · $10 out · $0.1 cache · $0.5 cache write per M')
                send(b'\x03'); time.sleep(.2)
                send(b'/context model-agents\r')
                wait_for('Context · advisor-fixture/executor', '1 AGENTS')
                send(b'\r')
                wait_for('Synthetic model guidance.')
                send(b'\x1b')
                wait_for('Context · advisor-fixture/executor')
                send(b'\x1b'); time.sleep(.2)
                send(b'Check the model instructions\r')
                wait_for('executor reply 1')
                call, = map(json.loads, (project / 'calls.jsonl').read_text().splitlines())
                assert 'Synthetic model guidance.' in call['system']
                assert 'Default agent guidance.' not in call['system']
                print('PASS Model Agents: profile shown by /context and sent to the synthetic model')
                print('PASS Model Picker Prices: row, input/output and cache rates')
            send(b'/quit\r')
            deadline=time.monotonic()+6
            while p.poll() is None and time.monotonic()<deadline:
                if select.select([master], [], [], .05)[0]:
                    try: os.read(master,65536)
                    except OSError: break
            assert p.wait(timeout=1) == 0
            print(f'PASS {cols}x{rows}: prompt history, resume, shortcut, native fallback, ID switch, Esc Esc, fork draft, undo; no external model calls')
        finally:
            if p.poll() is None: p.kill(); p.wait()
            os.close(master)

if __name__ == '__main__':
    smoke(34, 112)
    smoke(28, 65)
