#!/usr/bin/env python3
"""Container suite (spec-link S216, decisions C7 of drafts/v200-t3-computer.md): the first line of the app on a real pseudo terminal in one image.

Environment: REGISTRY (url of the local registry), HELPER (checkout, default /helper), IMAGE (name, for the result file), OUT (result folder, default /out),
SKIP_PM=1 skips pnpm, yarn and bun. HOME is made with a space and a non-ASCII letter. Every case prints PASS or FAIL with its facts; the exit code is 1 on
any FAIL. A "fact" that depends on npm and not on us (what npm prints with another registry) is recorded and only classified: works, npm text, or BAD
(a hang, a stack trace of ours, or no text at all).
"""
import fcntl, json, os, pty, re, select, shlex, shutil, signal, socket, struct, subprocess, sys, tempfile, termios, time

REG = os.environ['REGISTRY']
HELPER = os.environ.get('HELPER', '/helper')
IMAGE = os.environ.get('IMAGE', 'local').replace('/', '_').replace(':', '_')
OUT = os.environ.get('OUT', '/out')
HOME = tempfile.mkdtemp(prefix='Zoë müller ')
NODE_MAJOR = int(subprocess.check_output(['node', '-p', 'process.versions.node.split(".")[0]'], text=True).strip())
NODE_FULL = subprocess.check_output(['node', '-p', 'process.versions.node'], text=True).strip()
RESULTS = []


def base_env(**extra):
    env = {'PATH': os.environ['PATH'], 'HOME': HOME, 'LANG': 'C.UTF-8', 'TERM': 'xterm-256color', 'npm_config_registry': REG,
           'npm_config_update_notifier': 'false', 'npm_config_fund': 'false', 'npm_config_audit': 'false', 'npm_config_loglevel': 'warn'}
    env.update(extra)
    return {k: v for k, v in env.items() if v is not None}


class Pty:
    """A child on a real pseudo terminal of 80x24 (the default window of every terminal)."""
    def __init__(self, argv, env, cwd=None, rows=24, cols=80):
        self.out = b''
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            os.chdir(cwd or HOME)
            os.execvpe(argv[0], argv, env)
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
        self.status = None

    def text(self):
        return self.out.decode('utf8', 'replace')

    def pump(self, seconds):
        end = time.time() + seconds
        while time.time() < end:
            r, _, _ = select.select([self.fd], [], [], 0.05)
            if r:
                try:
                    data = os.read(self.fd, 65536)
                except OSError:
                    data = b''
                if not data:
                    break
                self.out += data
            if self.poll() is not None:
                break

    def poll(self):
        if self.status is None:
            pid, st = os.waitpid(self.pid, os.WNOHANG)
            if pid:
                self.status = st
                try:
                    while select.select([self.fd], [], [], 0.05)[0]:
                        d = os.read(self.fd, 65536)
                        if not d:
                            break
                        self.out += d
                except OSError:
                    pass
        if self.status is None:
            return None
        return os.WEXITSTATUS(self.status) if os.WIFEXITED(self.status) else 128 + os.WTERMSIG(self.status)

    def expect(self, needle, timeout=60, start=0):
        end = time.time() + timeout
        while time.time() < end:
            if needle in self.text()[start:]:
                return self.text().index(needle, start)
            if self.poll() is not None and needle not in self.text()[start:]:
                break
            self.pump(0.2)
        raise AssertionError(f'did not see {needle!r}; exit={self.poll()}; the end of the output:\n{self.text()[-1200:]}')

    def send(self, s):
        time.sleep(0.15)
        os.write(self.fd, s.encode())

    def wait(self, timeout=30):
        end = time.time() + timeout
        while time.time() < end:
            code = self.poll()
            if code is not None:
                return code
            self.pump(0.2)
        raise AssertionError(f'did not exit within {timeout} s; the end of the output:\n{self.text()[-800:]}')

    def kill(self):
        if self.poll() is None:
            os.kill(self.pid, signal.SIGKILL)
            os.waitpid(self.pid, 0)


def run_npx(line, env, timeout=120):
    """`sh -c '<line>'` on a pty; answers the question of npx with y. Returns (exit code, output)."""
    p = Pty(['sh', '-c', line], env)
    answered = False
    end = time.time() + timeout
    while time.time() < end and p.poll() is None:
        p.pump(0.3)
        if not answered and 'Ok to proceed?' in p.text():
            p.send('y\r')
            answered = True
    code = p.poll()
    if code is None:
        p.kill()
        return None, p.text()
    return code, p.text()


def classify(code, output):
    if code is None:
        return 'BAD (hang)'
    if code == 0:
        return 'works'
    if re.search(r'\n\s+at [^\n]*\.mjs', output) or not output.strip():
        return 'BAD (stack trace or no text)'
    return 'npm text'


class Driver:
    def __init__(self):
        self.proc = subprocess.Popen(['node', '/t/in_container/phone_driver.mjs', HELPER], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)

    def call(self, msg):
        self.proc.stdin.write(json.dumps(msg) + '\n')
        self.proc.stdin.flush()
        reply = json.loads(self.proc.stdout.readline())
        assert reply.get('op') != 'error', reply.get('message')
        return reply

    def stop(self):
        try:
            self.proc.stdin.write('{"op":"stop"}\n')
            self.proc.stdin.flush()
        except Exception:
            pass
        self.proc.kill()


def listening(host, port):
    s = socket.socket()
    s.settimeout(2)
    try:
        return s.connect_ex((host, port)) == 0
    finally:
        s.close()


def mcp_session(argv, env, messages, timeout=25):
    """Starts the entry that an AI program would start; sends the messages, returns the answers by id."""
    proc = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, text=True, cwd=HOME)
    try:
        for m in messages:
            proc.stdin.write(json.dumps(m) + '\n')
        proc.stdin.flush()
        answers = {}
        end = time.time() + timeout
        while len(answers) < len([m for m in messages if 'id' in m]) and time.time() < end:
            r, _, _ = select.select([proc.stdout], [], [], 0.2)
            if r:
                line = proc.stdout.readline()
                if not line:
                    break
                msg = json.loads(line)
                answers[msg.get('id')] = msg
        return answers
    finally:
        proc.kill()


def case(name):
    def wrap(fn):
        t0 = time.time()
        try:
            note = fn() or ''
            RESULTS.append({'case': name, 'ok': True, 'note': note})
            print(f'PASS {name} {note}', flush=True)
        except Exception as e:  # noqa: BLE001
            RESULTS.append({'case': name, 'ok': False, 'note': str(e)[-1500:]})
            print(f'FAIL {name}\n{str(e)[-1500:]}', flush=True)
        RESULTS[-1]['seconds'] = round(time.time() - t0, 1)
        return fn
    return wrap


STATE_DIR = os.path.join(HOME, '.local', 'state', 'stow-mcp')
ENTRY = {}

if NODE_MAJOR < 22:
    @case(f'Node {NODE_FULL} (too old): the fixed text, exit 4, nothing written')
    def _():
        shutil.rmtree(os.path.join(HOME, '.local'), ignore_errors=True)
        code, out = run_npx('cd ~ && npx stow-mcp@0.1.0 connect', base_env(npm_config_cache=tempfile.mkdtemp(prefix='cache ')), 120)
        assert code == 4, f'exit {code}, not 4\n{out[-800:]}'
        assert re.search(rf'This program needs Node \d+\.\d+\.\d+ or newer\. You have Node {re.escape(NODE_FULL)}\. Update Node and try again\.', out), out[-800:]
        assert not os.path.exists(os.path.join(HOME, '.local', 'state', 'stow-mcp')), 'something was written'
        assert not re.search(r'SyntaxError|\n\s+at ', out), f'a stack of ours before the text:\n{out[-600:]}'
        return 'exit 4'

    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, f'cases-{IMAGE}.json'), 'w') as f:
        json.dump({'image': os.environ.get('IMAGE'), 'node': NODE_FULL, 'results': RESULTS}, f, indent=1)
    print(f'== {os.environ.get("IMAGE")} node {NODE_FULL}: {len([r for r in RESULTS if r["ok"]])} passed, {len([r for r in RESULTS if not r["ok"]])} failed')
    sys.exit(0 if all(r['ok'] for r in RESULTS) else 1)



def connect_in_pty(answer_client='8\r', ctrl_c=False):
    """The two lines of the app: `cd ~` and `npx stow-mcp@0.1.0 connect`, on a pty of 80x24."""
    p = Pty(['sh', '-c', 'cd ~ && npx stow-mcp@0.1.0 connect'], base_env())
    try:
        end = time.time() + 120
        asked = False
        while time.time() < end and 'Phone cannot connect? Press P.' not in p.text():
            p.pump(0.3)
            if 'Ok to proceed?' in p.text() and not asked:
                before = p.text()
                assert 'stow-mcp@0.1.0' in before, f'the npx question does not name stow-mcp@0.1.0:\n{before[-600:]}'
                p.send('y\r')
                asked = True
            if p.poll() is not None:
                break
        assert 'Phone cannot connect? Press P.' in p.text(), f'no code was drawn:\n{p.text()[-1500:]}'
        shown = p.text()
        rows = [l for l in shown.split('\n') if re.search('[▀▄█]', l)]
        assert len(rows) >= 17, f'the code is not drawn whole in 80x24: {len(rows)} rows'
        m = re.search(r'Using Wi-Fi (\d+\.\d+\.\d+\.\d+) port (\d+)', shown)
        assert m, 'no "Using Wi-Fi" line'
        host, port = m.group(1), int(m.group(2))
        if ctrl_c:
            p.send('\x03')
            code = p.wait(15)
            assert code == 1, f'Ctrl-C ended with exit {code}, not 1\n{p.text()[-500:]}'
            assert not listening(host, port), f'something still listens on {host}:{port} after Ctrl-C'
            return f'exit 1, no listener on {port}'
        d = Driver()
        try:
            r = d.call({'op': 'screen', 'text': shown})
            p.expect('Type the 6 digits', 30)
            p.send(r['code'] + '\r')
            d.call({'op': 'allow'})
            end2 = time.time() + 60
            while time.time() < end2 and p.poll() is None:
                p.pump(0.3)
                if 'Which AI client do you use?' in p.text() and not getattr(p, 'answered', False):
                    p.answered = True  # since v2.0.0-t3 (S212) the question is asked when no single program is found; before, `other` was taken silently
                    p.send(answer_client)
            code = p.wait(40)
            out = p.text()
            assert code == 0, f'connect ended with exit {code}\n{out[-1200:]}'
            assert 'The link works.' in out, out[-800:]
            at = out.index('Add this MCP server to your AI client:')
            line = out[at:].split('\n')[1].strip('\r ')
            ENTRY['argv'] = shlex.split(line)
            return f'paired, entry {ENTRY["argv"][0]}'
        finally:
            d.stop()
    finally:
        p.kill()


@case('first line: npx names stow-mcp@0.1.0, the code is drawn whole in 80x24, the phone pairs, the link works, exit 0')
def _():
    return connect_in_pty()


@case('the printed entry: absolute node, a copy under HOME (not _npx), initialize echoes the asked version, tools/list answers')
def _():
    argv = ENTRY['argv']
    assert len(argv) >= 5 and os.path.isabs(argv[0]) and os.path.isabs(argv[1]), argv
    assert '_npx' not in argv[0] + argv[1], argv
    assert argv[1].startswith(HOME), f'the copy is not under HOME: {argv[1]}'
    assert os.path.realpath(argv[0]) == os.path.realpath(shutil.which('node')), (argv[0], shutil.which('node'))
    msgs = [{'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'suite', 'version': '1'}}},
            {'jsonrpc': '2.0', 'method': 'notifications/initialized'}, {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'}]
    a = mcp_session(argv, base_env(), msgs)
    assert a[1]['result']['protocolVersion'] == '2025-06-18', a.get(1)
    names = [t['name'] for t in a[2]['result']['tools']]
    assert 'list_dir' in names and len(names) >= 11, names
    return f'{len(names)} tools'


@case('npm cache clean and the removal of the npx cache do not break the entry')
def _():
    subprocess.run(['npm', 'cache', 'clean', '--force'], env=base_env(), check=True, capture_output=True)
    shutil.rmtree(os.path.join(HOME, '.npm', '_npx'), ignore_errors=True)
    a = mcp_session(ENTRY['argv'], base_env(), [{'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'}])
    assert 'result' in a[2], a
    return 'tools/list still answers'


@case('Ctrl-C at the code: exit 1 and no listener left')
def _():
    shutil.rmtree(STATE_DIR, ignore_errors=True)
    return connect_in_pty(ctrl_c=True)


@case('~/.npmrc with another registry: without the flag npm says why; the help line with --registry works; ignore-scripts works')
def _():
    cache = tempfile.mkdtemp(prefix='cache ')
    with open(os.path.join(HOME, '.npmrc'), 'w') as f:
        f.write('registry=http://127.0.0.1:9/\n')
    e = base_env(npm_config_registry=None, npm_config_cache=cache)
    code, out = run_npx('cd ~ && npx stow-mcp@0.1.0 version', e, 90)
    verdict = classify(code, out)
    assert verdict.startswith('npm text'), f'another registry in ~/.npmrc: {verdict}\n{out[-500:]}'
    code, out = run_npx(f'cd ~ && npx --registry={REG} stow-mcp@0.1.0 version', e, 90)
    assert code == 0 and '0.1.0' in out, f'the flag of the help line does not beat ~/.npmrc: exit {code}\n{out[-500:]}'
    code, out = run_npx('cd ~ && npx stow-mcp@0.1.0 version', base_env(npm_config_cache=tempfile.mkdtemp(prefix='cache '), npm_config_ignore_scripts='true'), 90)
    os.remove(os.path.join(HOME, '.npmrc'))
    assert code == 0 and '0.1.0' in out, f'ignore-scripts: exit {code}\n{out[-500:]}'
    return 'rc: npm text, flag: works, ignore-scripts: works'


@case('offline second run: the npx cache answers, or npm says why (never a hang)')
def _():
    cache = tempfile.mkdtemp(prefix='cache ')
    code, out = run_npx('cd ~ && npx stow-mcp@0.1.0 version', base_env(npm_config_cache=cache), 90)
    assert code == 0, out[-400:]
    code, out = run_npx('cd ~ && npx stow-mcp@0.1.0 version', base_env(npm_config_cache=cache, npm_config_offline='true', npm_config_registry='http://127.0.0.1:9/'), 90)
    verdict = classify(code, out)
    assert not verdict.startswith('BAD'), f'{verdict}\n{out[-500:]}'
    return verdict


def pm_install(name, install, run_version, run_install, env_extra):
    @case(f'{name}: dlx runs `version` or says why; `install` makes a complete private copy or refuses with a clear text')
    def _():
        r = subprocess.run(['sh', '-c', install], env=base_env(npm_config_registry='https://registry.npmjs.org/'), capture_output=True, text=True, timeout=400)
        assert r.returncode == 0, f'could not install {name}: {r.stderr[-400:]}'
        e = base_env(**env_extra)
        v = subprocess.run(['sh', '-c', run_version], env=e, capture_output=True, text=True, timeout=200, cwd=HOME)
        verdict = classify(v.returncode, v.stdout + v.stderr)
        assert not verdict.startswith('BAD'), f'{name} version: {verdict}\n{(v.stdout + v.stderr)[-500:]}'
        if verdict != 'works':
            return f'version: {verdict}'
        code, out = run_npx(run_install, e, 200)
        if code != 0:
            assert 'npx' in out or re.search(r'(?i)node|terminal|install', out), f'{name} install: no clear text\n{out[-500:]}'
            return f'version works, install: clear text, exit {code}'
        argv = shlex.split(out[out.index('Your AI client runs the helper with:'):].split('\n')[0].split(': ', 1)[1].strip('\r '))
        assert os.path.basename(argv[0]) in ('node', 'node.exe'), f'the entry stores {argv[0]} as node'
        shown = subprocess.run([argv[0], argv[1], '--version'], capture_output=True, text=True, timeout=30)
        assert shown.stdout.strip() == '0.1.0', shown
        copy = os.path.dirname(os.path.dirname(argv[1]))
        listed = set(subprocess.check_output(['tar', 'tzf', os.environ['TARBALL']], text=True).split())
        want = {n[len('package/'):] for n in listed if not n.endswith('/') and n != 'package/package.json'}
        have = {os.path.relpath(os.path.join(d, f), copy) for d, _, fs in os.walk(copy) for f in fs}
        assert want <= have, f'files missing from the private copy: {sorted(want - have)[:5]}'
        return 'version and install work, the copy is complete'


if os.environ.get('SKIP_PM') != '1' and NODE_MAJOR >= 22 and os.environ.get('TARBALL'):
    corepack = 'command -v corepack >/dev/null || npm i -g --force corepack >/dev/null 2>&1; corepack enable'
    pm_install('pnpm dlx', 'npm i -g pnpm@9', 'pnpm dlx stow-mcp@0.1.0 version', 'pnpm dlx stow-mcp@0.1.0 install', {})
    pm_install('yarn dlx', f'{corepack} && corepack prepare yarn@4 --activate', 'yarn dlx stow-mcp@0.1.0 version', 'yarn dlx stow-mcp@0.1.0 install',
               {'YARN_NPM_REGISTRY_SERVER': REG, 'YARN_UNSAFE_HTTP_WHITELIST': '*', 'YARN_ENABLE_TELEMETRY': '0'})
    pm_install('bunx', 'npm i -g bun', 'bunx stow-mcp@0.1.0 version', 'bunx stow-mcp@0.1.0 install', {'BUN_CONFIG_REGISTRY': REG})

os.makedirs(OUT, exist_ok=True)
with open(os.path.join(OUT, f'cases-{IMAGE}.json'), 'w') as f:
    json.dump({'image': os.environ.get('IMAGE'), 'node': NODE_FULL, 'results': RESULTS}, f, indent=1)
bad = [r for r in RESULTS if not r['ok']]
print(f'== {os.environ.get("IMAGE")} node {NODE_FULL}: {len(RESULTS) - len(bad)} passed, {len(bad)} failed')
sys.exit(1 if bad else 0)
