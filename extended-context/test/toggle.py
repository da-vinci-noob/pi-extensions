"""Check persisted settings and model windows in an offline Pi RPC session."""
import json
import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Timer

extension = Path(__file__).resolve().parents[1] / 'index.ts'
with TemporaryDirectory(prefix='pi-extended-context-') as home:
    state = Path(home) / 'extended-context.json'
    state.write_text('true\n')
    standard, extended = 32_000, 64_000
    cost = {'input': 1, 'output': 1, 'cacheRead': 0, 'cacheWrite': 0}
    tier = {**cost, 'input': 2, 'inputTokensAbove': standard}
    provider = {'baseUrl': 'http://127.0.0.1:1', 'api': 'openai-completions', 'apiKey': 'offline-fixture',
                'models': [{'id': 'tiered', 'contextWindow': extended, 'maxTokens': 2048,
                            'cost': {**cost, 'tiers': [tier]}}]}
    (Path(home) / 'models.json').write_text(json.dumps({'providers': {'fixture': provider}}))
    env = dict(PATH=os.environ['PATH'], HOME=home, PI_CODING_AGENT_DIR=home)
    args = ['pi', '--offline', '--no-session', '--no-extensions', '-e', str(extension), '--mode', 'rpc',
            '--model', 'fixture/tiered']
    with subprocess.Popen(args, cwd=home, env=env, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as pi:
        deadline = Timer(15, pi.kill)
        deadline.start()
        def request(kind, **params):
            pi.stdin.write(json.dumps(dict(id=kind, type=kind, **params)) + '\n')
            pi.stdin.flush()
            notice = None
            for line in pi.stdout:
                event = json.loads(line)
                if event.get('method') == 'notify':
                    notice = event['message']
                if event.get('id') == kind:
                    assert event['success'], event
                    return event['data'], notice
            raise AssertionError(f'Pi exited without handling {kind}')

        def window():
            return request('get_state')[0]['model']['contextWindow']

        try:
            assert window() == extended
            cases = [('', True), (' off', False), ('', False), (' on', True), (' status', True)]
            for suffix, enabled in cases:
                data, notice = request('prompt', message='/extended-context' + suffix)
                assert data['disposition'] == 'handled', data
                assert json.loads(state.read_text()) is enabled, (suffix, state.read_text())
                assert notice and notice.startswith(f"Extended context {'on' if enabled else 'off'}"), notice
                expected = extended if enabled else standard
                assert window() == expected, suffix
                if suffix in (' on', ' off'):
                    assert not request('new_session')[0]['cancelled']
                    assert window() == expected, suffix
            pi.stdin.close()
            assert pi.wait(timeout=5) == 0
        finally:
            deadline.cancel()
            if pi.poll() is None:
                pi.kill()

print('Extended context status, explicit on/off, and new session windows passed.')
