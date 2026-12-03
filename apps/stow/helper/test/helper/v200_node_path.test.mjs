// Group "helper": lane T3 round C2 (spec-link S211; decisions drafts/v200-t3-computer.md C2; audit gap G04).
// (a) The node path of the entry that an AI program starts is the MOST STABLE path that resolves to the running Node: an alias of a
//     fixed list (Homebrew `<prefix>/opt/node*/bin/node`, then `<prefix>/bin/node`, for the prefixes /opt/homebrew, /usr/local and
//     /home/linuxbrew/.linuxbrew; never a shim such as ~/.volta/bin/node) that has the same real path as process.execPath and is owned
//     by root or by the user and is not writable by group or others; else process.execPath.
// (b) `doctor` and `list` read the entry of Claude Code (`claude mcp get stow`, only when the `claude` program is found) and of
//     ~/.cursor/mcp.json, and when the node or the copy that the entry names is gone they print ONE fixed sentence with the exact repair line.
//
// Why it works: the file system is the in-memory FakeFs with real symlinks, owners and modes, laid out like a Homebrew install (the Cellar
// folder holds the file, `opt/node` and `bin/node` are links), so the test decides by what a person's disk looks like. The `claude mcp get`
// answers are copies of what the real Claude Code 2.1.334 printed on 2026-12-01 for a missing node (see test-real/claude_real.test.mjs,
// which checks the same format against the real program).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as config from '../../src/config.mjs';
import { main } from '../../src/cli.mjs';
import { FakeClock } from './support/clock.mjs';
import { FakeTls, fakeServerCert, scriptedPhone } from './support/sockets.mjs';
import { FakeFs } from './support/fs.mjs';
import { makeDeps, plantPairing, plantRoot, INSTALL_LINES, LINUX_STORE_ROOT } from './support/misc.mjs';
import { makeRecord } from './support/util.mjs';

const stableNodePath = (...a) => config.stableNodePath(...a);
const ROOT = LINUX_STORE_ROOT;
const SRV = fakeServerCert('phone');
const REC = makeRecord('v200-c2', { phoneCertPem: SRV.certPem, fpPBytes: SRV.pin, phoneLabel: 'Galaxy S22' });
const USER = 501;

/** A Homebrew layout on a FakeFs: the file in the Cellar, `opt/<formula>` a link to its folder, `bin/node` a link to the file. */
function brew(fs, { prefix = '/opt/homebrew', formula = 'node', version = '25.1.0', mode = 0o755, uid = USER, opt = true, bin = true } = {}) {
  const real = `${prefix}/Cellar/${formula}/${version}/bin/node`;
  fs.put(real, '\x7fELF', { mode, uid, dirMode: 0o755 });
  if (opt) fs.symlink(`${prefix}/opt/${formula}`, `${prefix}/Cellar/${formula}/${version}`, { uid });
  if (bin) fs.symlink(`${prefix}/bin/node`, real, { uid });
  return real;
}
const nodeWorld = (o = {}) => {
  const w = makeDeps({ fs: new FakeFs({ uid: USER }), deps: { platform: o.platform ?? 'darwin', homedir: '/Users/u', uid: USER, execPath: '/unset', ...o.deps } });
  return w;
};

// ================================================================ (a) the stable path

test('S211 Homebrew on Apple silicon: the opt link wins over the Cellar path that process.execPath shows (it survives brew upgrade)', async () => {
  const w = nodeWorld();
  w.deps.execPath = brew(w.fs);
  assert.equal(await stableNodePath(w.deps), '/opt/homebrew/opt/node/bin/node');
});

test('S211 Homebrew on Intel (/usr/local) and on Linux (/home/linuxbrew/.linuxbrew): the same rule for each prefix', async () => {
  for (const prefix of ['/usr/local', '/home/linuxbrew/.linuxbrew']) {
    const w = nodeWorld({ platform: prefix === '/usr/local' ? 'darwin' : 'linux' });
    w.deps.execPath = brew(w.fs, { prefix, version: '24.0.2' });
    assert.equal(await stableNodePath(w.deps), `${prefix}/opt/node/bin/node`, prefix);
  }
});

test('S211 a versioned formula (node@22): `opt/node@22/bin/node` is the alias', async () => {
  const w = nodeWorld();
  w.deps.execPath = brew(w.fs, { formula: 'node@22', version: '22.14.1' });
  assert.equal(await stableNodePath(w.deps), '/opt/homebrew/opt/node@22/bin/node');
});

test('S211 no opt link but a bin/node link to the same file: `<prefix>/bin/node`', async () => {
  const w = nodeWorld();
  w.deps.execPath = brew(w.fs, { opt: false });
  assert.equal(await stableNodePath(w.deps), '/opt/homebrew/bin/node');
});

test('S211 the list order is the rule: opt/node* (names in order) before bin/node, and /opt/homebrew before /usr/local', async () => {
  const w = nodeWorld();
  const real = brew(w.fs, { formula: 'node@22', version: '22.14.1' });
  w.fs.symlink('/opt/homebrew/opt/node-extra', '/opt/homebrew/Cellar/node@22/22.14.1', { uid: USER });
  w.fs.symlink('/usr/local/opt/node/bin/node', real, { uid: USER });
  w.deps.execPath = real;
  assert.equal(await stableNodePath(w.deps), '/opt/homebrew/opt/node-extra/bin/node', 'node-extra sorts before node@22; the opt links come before bin/node');
});

test('S211 an alias that resolves to ANOTHER node (brew upgraded while this node still runs) is not used: process.execPath stays', async () => {
  const w = nodeWorld();
  const running = brew(w.fs, { version: '25.1.0', opt: false, bin: false });
  brew(w.fs, { version: '26.0.0' }); // opt/node and bin/node now point at 26.0.0
  w.deps.execPath = running;
  assert.equal(await stableNodePath(w.deps), running);
});

test('S211 a node that is writable by group or others is not used through an alias; owned by another user is not used; owned by root or the user is', async () => {
  const cases = [
    { mode: 0o775, uid: USER, want: 'exec', why: 'group-writable' },
    { mode: 0o757, uid: USER, want: 'exec', why: 'world-writable' },
    { mode: 0o755, uid: 777, want: 'exec', why: 'owned by another user' },
    { mode: 0o755, uid: 0, want: 'alias', why: 'owned by root' },
    { mode: 0o755, uid: USER, want: 'alias', why: 'owned by the user' },
    { mode: 0o700, uid: USER, want: 'alias', why: 'private to the user' },
  ];
  for (const c of cases) {
    const w = nodeWorld();
    const real = brew(w.fs, { mode: c.mode, uid: c.uid });
    w.deps.execPath = real;
    assert.equal(await stableNodePath(w.deps), c.want === 'alias' ? '/opt/homebrew/opt/node/bin/node' : real, c.why);
  }
});

test('S211 the Volta shim is refused: ~/.volta/bin/node with the same real path as process.execPath is not an alias of the list', async () => {
  const w = nodeWorld();
  const real = '/Users/u/.volta/tools/image/node/22.14.0/bin/node';
  w.fs.put(real, 'x', { mode: 0o755, uid: USER, dirMode: 0o755 });
  w.fs.symlink('/Users/u/.volta/bin/node', real, { uid: USER });
  w.deps.execPath = real;
  assert.equal(await stableNodePath(w.deps), real);
});

test('S211 nvm, fnm and a plain install have no alias of the list: process.execPath stays exactly as it is', async () => {
  for (const real of ['/Users/u/.nvm/versions/node/v24.13.0/bin/node', '/Users/u/.local/share/fnm/node-versions/v22.14.0/installation/bin/node', '/usr/bin/node', '/home/u/Library/Application Support/x y/node']) {
    const w = nodeWorld();
    w.fs.put(real, 'x', { mode: 0o755, uid: USER, dirMode: 0o755 });
    w.deps.execPath = real;
    assert.equal(await stableNodePath(w.deps), real, real);
  }
});

test('S211 win32 never looks for an alias: process.execPath stays, with its backslashes', async () => {
  const w = nodeWorld({ platform: 'win32', deps: { homedir: 'C:\\Users\\Zoë', uid: null } });
  brew(w.fs); // a Homebrew layout on the fake disk must not matter on Windows
  w.deps.execPath = 'C:\\Program Files\\nodejs\\node.exe';
  assert.equal(await stableNodePath(w.deps), 'C:\\Program Files\\nodejs\\node.exe');
});

test('S211 a file system that refuses (EACCES on the folder, a missing process.execPath) never throws: process.execPath stays', async () => {
  const w = nodeWorld();
  const real0 = brew(w.fs);
  w.deps.execPath = real0;
  const real = w.deps.fs;
  w.deps.fs = new Proxy(real, { get: (t, k) => (k === 'readdir' ? async () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
  const got = await stableNodePath(w.deps);
  assert.ok([real0, '/opt/homebrew/bin/node'].includes(got), `an unreadable folder is skipped or the answer is process.execPath: ${got}`);
  w.deps.execPath = '/nowhere/node';
  assert.equal(await stableNodePath(w.deps), '/nowhere/node');
});

// ---- the entry that an AI program starts uses it (claude-code line, cursor JSON, other, the install command)

function pkgWorld({ uidForBrew = USER } = {}) {
  const w = makeDeps({ fs: new FakeFs({ uid: USER }), deps: { platform: 'darwin', homedir: '/Users/u', uid: uidForBrew, scriptPath: '/pkg/bin/stow-mcp.mjs', env: { XDG_STATE_HOME: undefined }, installLines: INSTALL_LINES } });
  for (const [p, c] of Object.entries({ '/pkg/package.json': JSON.stringify({ name: 'stow-mcp', version: '0.1.0', files: ['bin', 'src', 'install-lines.json'] }), '/pkg/bin/stow-mcp.mjs': 'x\n', '/pkg/src/cli.mjs': 'y\n', '/pkg/install-lines.json': JSON.stringify(INSTALL_LINES) })) w.fs.put(p, c, { mode: 0o644, dirMode: 0o755 });
  w.deps.execPath = brew(w.fs);
  return w;
}
const STORE = '/Users/u/Library/Application Support/stow-mcp';

test('S211 install prints the command of the AI client with the stable node path, not the Cellar path', async () => {
  const w = pkgWorld();
  assert.equal(await main(['install'], w.deps), 0);
  assert.ok(w.stdout.text().includes(`Your AI client runs the helper with: "/opt/homebrew/opt/node/bin/node" "${STORE}/app/0.1.0/bin/stow-mcp.mjs"`), w.stdout.text());
  assert.ok(!w.stdout.text().includes('/Cellar/'), w.stdout.text());
});

test('S211 install --client claude-code shows the `claude mcp add` line with the stable node path', async () => {
  const w = pkgWorld();
  plantPairing(w.fs, REC, { root: STORE });
  w.deps.stdin.push('n\n'); w.deps.stdin.end();
  await main(['install', '--client', 'claude-code'], w.deps);
  assert.ok(w.stdout.text().includes(`-- /opt/homebrew/opt/node/bin/node '${STORE}/app/0.1.0/bin/stow-mcp.mjs' run --pairing ${REC.id}`), w.stdout.text());
  assert.ok(!w.stdout.text().includes('/Cellar/'));
});

test('S211 the entry never points into an npx cache, whatever the alias is (S94 stays)', async () => {
  const w = pkgWorld();
  assert.equal(await main(['install'], w.deps), 0);
  assert.ok(!/_npx/.test(w.stdout.text()));
});

// ================================================================ (b) doctor and list read the entry of the AI program

const CLAUDE = '/usr/local/bin/claude';
const GET_HEAD = ['stow:', '  Scope: User config (available in all your projects)'];
/** What `claude mcp get stow` printed for an entry (the real format of Claude Code 2.1.334). */
const getOutput = ({ command, args, status = '✔ Connected', issue }) => [...GET_HEAD, `  Status: ${status}`, ...(issue ? [`  Issue: ${issue}`] : []), '  Type: stdio', `  Command: ${command}`, `  Args: ${args}`, '  Environment:', '', 'To remove this server, run: claude mcp remove stow -s user', ''].join('\n');
const NODE_OK = '/usr/local/bin/node';
const NODE_GONE = '/Users/u/.nvm/versions/node/v22.12.0/bin/node';
const COPY = `${ROOT}/app/0.1.0/bin/stow-mcp.mjs`;
const ARGS = (bin = COPY) => `${bin} run --pairing ${REC.id}`;

function entryWorld({ claude = true, get, cursor, link = false } = {}) {
  const clock = new FakeClock();
  const w = makeDeps({ clock, deps: { env: { PATH: '/usr/local/bin' }, homedir: '/home/u' } });
  const tls = new FakeTls({ clock, behavior: link ? { type: 'server', certPem: SRV.certPem, certDer: SRV.certDer, phone: scriptedPhone({}) } : { type: 'refuse' } });
  w.deps.tls = tls; w.tls = tls;
  plantRoot(w.fs, ROOT);
  plantPairing(w.fs, REC, { root: ROOT });
  w.fs.put(NODE_OK, 'x', { mode: 0o755, dirMode: 0o755 });
  w.fs.put(COPY, 'x', { mode: 0o600 });
  if (claude) w.fs.put(CLAUDE, 'x', { mode: 0o755, dirMode: 0o755 });
  if (get !== undefined) w.spawn.results.push(get);
  if (cursor !== undefined) w.fs.put('/home/u/.cursor/mcp.json', typeof cursor === 'string' ? cursor : JSON.stringify(cursor, null, 2), { mode: 0o600 });
  w.fs.ops.length = 0;
  return w;
}
const out = (w) => w.stdout.text() + w.stderr.text();
const repair = (client, path) => `Your AI program starts Stow with a file that is gone: ${path}. Repair it by running exactly this line in your own terminal window: npx stow-mcp@0.1.0 install --client ${client}`;
const sentences = (w) => out(w).split('\n').filter((l) => l.startsWith('Your AI program starts Stow with a file that is gone:'));
const cursorEntry = (command, bin = COPY) => ({ mcpServers: { other: { command: '/nonexistent/other' }, stow: { type: 'stdio', command, args: [bin, 'run', '--pairing', REC.id] } } });

test('S211 list: Claude Code starts a node that is gone: one fixed sentence with the exact repair line, after the rows, exit 0', async () => {
  const w = entryWorld({ get: { code: 0, stdout: getOutput({ command: NODE_GONE, args: ARGS(), status: '✘ Failed to connect', issue: `ENOENT: no such file or directory, posix_spawn '${NODE_GONE}'` }), stderr: '' } });
  assert.equal(await main(['list'], w.deps), 0);
  assert.deepEqual(sentences(w), [repair('claude-code', NODE_GONE)]);
  assert.ok(out(w).indexOf('Galaxy S22') < out(w).indexOf('Your AI program starts Stow'), 'the rows come first');
  assert.deepEqual(w.spawn.calls.map((c) => [c.file, c.args, c.opts?.cwd]), [[CLAUDE, ['mcp', 'get', 'stow'], '/home/u']], 'one call: claude mcp get stow, from the home folder');
});

test('S211 doctor: the link works and the copy of the entry is gone: the sentence names the copy; doctor still exits 0', async () => {
  const gone = `${ROOT}/app/0.0.9/bin/stow-mcp.mjs`;
  const w = entryWorld({ link: true, get: { code: 0, stdout: getOutput({ command: NODE_OK, args: ARGS(gone), status: '✘ Failed to connect', issue: 'Server exited' }), stderr: '' } });
  let rc = null;
  main(['doctor'], w.deps).then((x) => { rc = x; });
  await w.clock.run(2000);
  assert.equal(rc, 0);
  assert.ok(out(w).includes('The link to the phone works.'));
  assert.deepEqual(sentences(w), [repair('claude-code', gone)]);
});

test('S211 a copy path with spaces and a non-ASCII letter is named whole (the Args line is cut at " run --pairing ")', async () => {
  const gone = '/Users/Zoë müller/Library/Application Support/stow-mcp/app/0.1.0/bin/stow-mcp.mjs';
  const w = entryWorld({ get: { code: 0, stdout: getOutput({ command: NODE_OK, args: ARGS(gone) }), stderr: '' } });
  await main(['list'], w.deps);
  assert.deepEqual(sentences(w), [repair('claude-code', gone)]);
});

test('S211 nothing is gone: no sentence (a failed connection with both files present is not our sentence)', async () => {
  const w = entryWorld({ get: { code: 0, stdout: getOutput({ command: NODE_OK, args: ARGS(), status: '✘ Failed to connect', issue: 'Server exited' }), stderr: '' } });
  await main(['list'], w.deps);
  assert.deepEqual(sentences(w), []);
});

test('S211 the claude program is not found: nothing is started and no sentence; `claude mcp get` exits non-zero (no entry): no sentence', async () => {
  const none = entryWorld({ claude: false });
  await main(['list'], none.deps);
  assert.deepEqual(none.spawn.calls, []);
  assert.deepEqual(sentences(none), []);
  const missing = entryWorld({ get: { code: 1, stdout: '', stderr: 'No MCP server found with name: stow' } });
  await main(['list'], missing.deps);
  assert.deepEqual(sentences(missing), []);
});

test('S211 an entry whose command is not an absolute path (a bare "node") is not judged', async () => {
  const w = entryWorld({ get: { code: 0, stdout: getOutput({ command: 'node', args: ARGS() }), stderr: '' } });
  await main(['list'], w.deps);
  assert.deepEqual(sentences(w), []);
});

test('S211 Cursor: ~/.cursor/mcp.json names a node that is gone: the sentence with `install --client cursor`; only the stow entry is judged', async () => {
  const w = entryWorld({ claude: false, cursor: cursorEntry(NODE_GONE) });
  assert.equal(await main(['list'], w.deps), 0);
  assert.deepEqual(sentences(w), [repair('cursor', NODE_GONE)]);
});

test('S211 Cursor: the node exists and the copy is gone: the sentence names the copy', async () => {
  const gone = `${ROOT}/app/0.0.1/bin/stow-mcp.mjs`;
  const w = entryWorld({ claude: false, cursor: cursorEntry(NODE_OK, gone) });
  await main(['list'], w.deps);
  assert.deepEqual(sentences(w), [repair('cursor', gone)]);
});

test('S211 Cursor: a healthy entry, no stow entry, a file that is not plain JSON: no sentence', async () => {
  for (const cursor of [cursorEntry(NODE_OK), { mcpServers: { other: { command: '/nonexistent/other' } } }, '{ "mcpServers": // comment\n {} }']) {
    const w = entryWorld({ claude: false, cursor });
    await main(['list'], w.deps);
    assert.deepEqual(sentences(w), [], JSON.stringify(cursor).slice(0, 60));
  }
});

test('S211 both programs broken: two sentences, Claude Code first, each with its own repair line', async () => {
  const w = entryWorld({ get: { code: 0, stdout: getOutput({ command: NODE_GONE, args: ARGS() }), stderr: '' }, cursor: cursorEntry(NODE_GONE) });
  await main(['list'], w.deps);
  assert.deepEqual(sentences(w), [repair('claude-code', NODE_GONE), repair('cursor', NODE_GONE)]);
});

test('S211 the sentence is one fixed text of the table, filled with the file and the line only, and no control character of the entry reaches the terminal', async () => {
  const w = entryWorld({ claude: false, cursor: cursorEntry('/gone/\u001b[31mred\u0007/node') });
  await main(['list'], w.deps);
  assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(out(w).replace(/\n/g, '')), JSON.stringify(out(w)));
  assert.equal(sentences(w).length, 1);
});

test('S211 on win32 the repair line is the npx.cmd line', async () => {
  const w = entryWorld({ claude: false, cursor: cursorEntry('C:\\gone\\node.exe') });
  w.deps.platform = 'win32'; w.deps.env = { LOCALAPPDATA: '/win/local' }; w.deps.uid = null; w.deps.homedir = '/home/u';
  await main(['list'], w.deps);
  assert.ok(out(w).includes('exactly this line in your own terminal window: npx.cmd stow-mcp@0.1.0 install --client cursor'), out(w));
});
