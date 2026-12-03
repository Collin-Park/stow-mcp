// Group "helper": AI client config writer (api-link-v1 6.6, spec 4.3). Rules S79, S94, S101 (mcp.json), S147.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupLine, assertSafeEntry, renderCursorDiff, writeCursorConfig, removeCursorEntry, mcpJsonWarning } from '../../src/config.mjs';
import { StowError } from '../../src/errors.mjs';
import { FakeFs, SimulatedKill } from './support/fs.mjs';
import { makeDeps } from './support/misc.mjs';

const code = (c) => (e) => e instanceof StowError && e.code === c;
const NODE = '/usr/local/bin/node';
const BIN = '/home/u/.local/state/stow-mcp/app/0.1.0/bin/stow-mcp.mjs';
const ID = '3f9ac01271aaaa9b';

/** POSIX shell word splitting (single quotes, double quotes, backslash). */
function tokenize(text) {
  const out = []; let cur = null; let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) { if (cur !== null) { out.push(cur); cur = null; } i += 1; continue; }
    cur ??= '';
    if (ch === "'") { const j = text.indexOf("'", i + 1); if (j < 0) throw new Error('unterminated quote'); cur += text.slice(i + 1, j); i = j + 1; }
    else if (ch === '"') { let j = i + 1; while (j < text.length && text[j] !== '"') { if (text[j] === '\\' && '"\\$`'.includes(text[j + 1])) j += 1; cur += text[j]; j += 1; } if (j >= text.length) throw new Error('unterminated quote'); i = j + 1; }
    else if (ch === '\\') { cur += text[i + 1]; i += 2; }
    else { cur += ch; i += 1; }
  }
  if (cur !== null) out.push(cur);
  return out;
}

// ================================================================ setupLine (S94, S147)

test('S94 setupLine claude-code: argv is exactly the claude mcp add command with absolute paths and --pairing <long id>', () => {
  const r = setupLine({ client: 'claude-code', nodePath: NODE, binPath: BIN, pairingId: ID });
  assert.deepEqual(r.argv, ['mcp', 'add', '--transport', 'stdio', '--scope', 'user', 'stow', '--', NODE, BIN, 'run', '--pairing', ID]);
  assert.equal(r.json, undefined);
  assert.equal(typeof r.text, 'string');
});

test('S94 setupLine claude-code: the text is the shell-quoted command and splits back into claude + argv', () => {
  const r = setupLine({ client: 'claude-code', nodePath: NODE, binPath: BIN, pairingId: ID });
  assert.deepEqual(tokenize(r.text), ['claude', ...r.argv]);
});

test('S94 setupLine cursor: json is the mcpServers.stow entry with type stdio, command and args, and the text is that JSON', () => {
  const r = setupLine({ client: 'cursor', nodePath: NODE, binPath: BIN, pairingId: ID });
  assert.deepEqual(r.json, { mcpServers: { stow: { type: 'stdio', command: NODE, args: [BIN, 'run', '--pairing', ID] } } });
  assert.equal(r.argv, undefined);
  assert.deepEqual(JSON.parse(r.text), r.json);
});

test('S94 setupLine other: the text is the plain command line of a stdio server', () => {
  const r = setupLine({ client: 'other', nodePath: NODE, binPath: BIN, pairingId: ID });
  const tokens = tokenize(r.text);
  assert.equal(tokens[tokens.indexOf(BIN) - 1], NODE, 'the node path comes right before the entry path');
  assert.deepEqual(tokens.slice(tokens.indexOf(BIN)), [BIN, 'run', '--pairing', ID]);
});

test('S94 no setup line ever holds npx, @latest, cmd /c, a PATH lookup of node, or --phone', () => {
  for (const client of ['claude-code', 'cursor', 'other']) {
    const r = setupLine({ client, nodePath: NODE, binPath: BIN, pairingId: ID });
    const all = JSON.stringify(r);
    assert.ok(!/npx|@latest|cmd \/c|cmd\.exe|--phone|stow-mcp (run|connect)/.test(all.replace(BIN, '')), client);
    assert.ok(all.includes('--pairing'));
    assert.ok(all.includes(NODE));
  }
});

const AWKWARD = ['/Users/a b/bin/node', '/opt/a&b/node', '/opt/a^b/node', '/opt/100%/node', "/opt/it's/node", '/opt/a"b/node', '/opt/$HOME/node', '/opt/a;b/node', '/opt/(x)/node', '/opt/a`b/node'];
for (const node of AWKWARD) {
  test(`S147 a node path ${JSON.stringify(node)} stays ONE argument in the printed command`, () => {
    const bin = `${node.replace(/node$/, '')}stow root/app/0.1.0/bin/stow-mcp.mjs`;
    const r = setupLine({ client: 'claude-code', nodePath: node, binPath: bin, pairingId: ID });
    assert.deepEqual(r.argv.slice(8, 10), [node, bin], 'argv holds the raw strings');
    assert.deepEqual(tokenize(r.text), ['claude', ...r.argv], 'the text splits back to the same arguments');
    const o = setupLine({ client: 'other', nodePath: node, binPath: bin, pairingId: ID });
    const tk = tokenize(o.text);
    assert.equal(tk[tk.indexOf(bin) - 1], node);
    assert.deepEqual(tk.slice(tk.indexOf(bin)), [bin, 'run', '--pairing', ID]);
  });
}

test('S147 a Windows node path with spaces is quoted in the printed command', () => {
  const node = 'C:\\Program Files\\nodejs\\node.exe';
  const bin = 'C:\\Users\\Jo Doe\\AppData\\Local\\stow-mcp\\app\\0.1.0\\bin\\stow-mcp.mjs';
  const r = setupLine({ client: 'claude-code', nodePath: node, binPath: bin, pairingId: ID });
  assert.ok(/["']C:\\Program Files\\nodejs\\node\.exe["']/.test(r.text), r.text);
  assert.ok(/["']C:\\Users\\Jo Doe\\AppData\\Local\\stow-mcp\\app\\0\.1\.0\\bin\\stow-mcp\.mjs["']/.test(r.text), r.text);
  assert.deepEqual(r.argv.slice(8, 10), [node, bin]);
});

test('S94 setupLine of cursor keeps awkward paths as raw JSON strings', () => {
  const node = "/opt/a b&c%/it's/node";
  const r = setupLine({ client: 'cursor', nodePath: node, binPath: BIN, pairingId: ID });
  assert.equal(r.json.mcpServers.stow.command, node);
  assert.equal(JSON.parse(r.text).mcpServers.stow.command, node);
});

// ================================================================ assertSafeEntry (S94)

test('S94 assertSafeEntry accepts absolute node and entry paths on posix and win32', () => {
  assert.doesNotThrow(() => assertSafeEntry({ nodePath: NODE, binPath: BIN, platform: 'linux' }));
  assert.doesNotThrow(() => assertSafeEntry({ nodePath: '/Users/u/Library/Application Support/stow-mcp/x/node', binPath: '/Users/u/Library/Application Support/stow-mcp/app/0.1.0/bin/stow-mcp.mjs', platform: 'darwin' }));
  assert.doesNotThrow(() => assertSafeEntry({ nodePath: 'C:\\Program Files\\nodejs\\node.exe', binPath: 'C:\\Users\\u\\AppData\\Local\\stow-mcp\\app\\0.1.0\\bin\\stow-mcp.mjs', platform: 'win32' }));
});

for (const rel of ['node', './node', '../bin/node', 'bin/node', 'node.exe', '~/bin/node']) {
  test(`S94 a relative node path ${JSON.stringify(rel)} throws config_relative_path`, () => {
    assert.throws(() => assertSafeEntry({ nodePath: rel, binPath: BIN, platform: 'linux' }), code('config_relative_path'));
  });
  test(`S94 a relative entry path ${JSON.stringify(rel)} throws config_relative_path`, () => {
    assert.throws(() => assertSafeEntry({ nodePath: NODE, binPath: rel, platform: 'linux' }), code('config_relative_path'));
  });
}

test('S94 a Windows drive path is not absolute on posix, and a posix path with no drive is not a safe win32 entry', () => {
  assert.throws(() => assertSafeEntry({ nodePath: 'C:\\x\\node.exe', binPath: BIN, platform: 'linux' }), code('config_relative_path'));
  assert.throws(() => assertSafeEntry({ nodePath: 'node.exe', binPath: 'C:\\x\\stow-mcp.mjs', platform: 'win32' }), code('config_relative_path'));
});

test('S94 any path segment _npx throws config_npx_cache, in the entry and in the node path, on posix and win32', () => {
  for (const binPath of ['/home/u/.npm/_npx/abc123/node_modules/stow-mcp/bin/stow-mcp.mjs', '/_npx/x/bin/stow-mcp.mjs', '/a/_npx']) {
    assert.throws(() => assertSafeEntry({ nodePath: NODE, binPath, platform: 'linux' }), code('config_npx_cache'), binPath);
  }
  assert.throws(() => assertSafeEntry({ nodePath: '/home/u/.npm/_npx/1/node', binPath: BIN, platform: 'linux' }), code('config_npx_cache'));
  assert.throws(() => assertSafeEntry({ nodePath: 'C:\\node\\node.exe', binPath: 'C:\\Users\\u\\AppData\\Local\\npm-cache\\_npx\\1\\node_modules\\stow-mcp\\bin\\stow-mcp.mjs', platform: 'win32' }), code('config_npx_cache'));
});

test('S94 a segment that merely starts with _npx is fine', () => {
  assert.doesNotThrow(() => assertSafeEntry({ nodePath: NODE, binPath: '/home/u/_npxfoo/app/0.1.0/bin/stow-mcp.mjs', platform: 'linux' }));
  assert.doesNotThrow(() => assertSafeEntry({ nodePath: NODE, binPath: '/home/u/my_npx/app/0.1.0/bin/stow-mcp.mjs', platform: 'linux' }));
});

test('S94 npx itself as the command throws config_uses_npx', () => {
  assert.throws(() => assertSafeEntry({ nodePath: '/usr/local/bin/npx', binPath: BIN, platform: 'linux' }), code('config_uses_npx'));
  assert.throws(() => assertSafeEntry({ nodePath: 'C:\\Program Files\\nodejs\\npx.cmd', binPath: 'C:\\x\\stow-mcp.mjs', platform: 'win32' }), code('config_uses_npx'));
});

test('S94 assertSafeEntry throws StowError, never a plain Error', () => {
  try { assertSafeEntry({ nodePath: 'node', binPath: BIN, platform: 'linux' }); assert.fail('did not throw'); } catch (e) { assert.ok(e instanceof StowError); }
});

// ================================================================ renderCursorDiff

const ENTRY = { type: 'stdio', command: NODE, args: [BIN, 'run', '--pairing', ID] };
const oldDoc = (o = {}) => `${JSON.stringify({ theme: 'dark', mcpServers: { alpha: { command: 'a', args: ['1'] }, stow: { type: 'stdio', command: '/old/node', args: ['/old/bin/stow-mcp.mjs', 'run', '--pairing', 'aaaaaaaaaaaaaaaa'] }, omega: { url: 'https://example.invalid/mcp' } }, tail: [1, { a: 2 }], ...o }, null, 2)}\n`;

test('S94 renderCursorDiff with no old file gives {mcpServers:{stow: entry}} and a diff that shows the new command', () => {
  const r = renderCursorDiff(null, ENTRY);
  assert.deepEqual(JSON.parse(r.newText), { mcpServers: { stow: ENTRY } });
  assert.equal(typeof r.diff, 'string');
  assert.ok(r.diff.includes(NODE) && r.diff.includes(ID));
});

test('S94 renderCursorDiff replaces only mcpServers.stow, in place, and keeps every other key and server and the key order', () => {
  const r = renderCursorDiff(oldDoc(), ENTRY);
  const got = JSON.parse(r.newText);
  const was = JSON.parse(oldDoc());
  assert.deepEqual(Object.keys(got), Object.keys(was));
  assert.deepEqual(Object.keys(got.mcpServers), ['alpha', 'stow', 'omega']);
  assert.deepEqual(got.mcpServers.stow, ENTRY);
  assert.deepEqual(got.mcpServers.alpha, was.mcpServers.alpha);
  assert.deepEqual(got.mcpServers.omega, was.mcpServers.omega);
  assert.equal(got.theme, 'dark');
  assert.deepEqual(got.tail, was.tail);
});

test('S94 renderCursorDiff shows the old and the new command in the diff', () => {
  const r = renderCursorDiff(oldDoc(), ENTRY);
  assert.ok(r.diff.includes('/old/node') && r.diff.includes(NODE));
});

test('S94 renderCursorDiff adds stow after the existing servers when there is none', () => {
  const old = `${JSON.stringify({ mcpServers: { alpha: { command: 'a' }, beta: { command: 'b' } } })}\n`;
  const got = JSON.parse(renderCursorDiff(old, ENTRY).newText);
  assert.deepEqual(Object.keys(got.mcpServers), ['alpha', 'beta', 'stow']);
});

test('S94 renderCursorDiff creates mcpServers when the file has none and keeps the other top-level keys', () => {
  const got = JSON.parse(renderCursorDiff('{"theme":"dark"}', ENTRY).newText);
  assert.deepEqual(got, { theme: 'dark', mcpServers: { stow: ENTRY } });
});

test('S94 renderCursorDiff keeps a server that is called __proto__ or constructor', () => {
  const old = '{"mcpServers":{"constructor":{"command":"c"},"__proto__":{"command":"p"}}}';
  const got = JSON.parse(renderCursorDiff(old, ENTRY).newText);
  assert.deepEqual(Object.keys(got.mcpServers).sort(), ['__proto__', 'constructor', 'stow']);
  assert.equal(Object.getPrototypeOf(got.mcpServers), Object.prototype);
});

for (const [label, text] of Object.entries({
  'a trailing comma': '{"mcpServers":{"a":{"command":"x"},}}',
  'a comment': '{\n// my servers\n"mcpServers":{}}',
  'truncated JSON': '{"mcpServers":',
  'an array': '[]',
  'null': 'null',
  'a string': '"x"',
  'mcpServers as an array': '{"mcpServers":[]}',
  'mcpServers as a string': '{"mcpServers":"x"}',
  'mcpServers as null': '{"mcpServers":null}',
})) {
  test(`S147 renderCursorDiff refuses an old config that is ${label} (it is never rewritten)`, () => {
    assert.throws(() => renderCursorDiff(text, ENTRY), StowError);
  });
}

// ================================================================ removeCursorEntry (S79)

test('S79 removeCursorEntry removes only mcpServers.stow and keeps order and all other content', () => {
  const got = JSON.parse(removeCursorEntry(oldDoc()));
  const was = JSON.parse(oldDoc());
  assert.deepEqual(Object.keys(got.mcpServers), ['alpha', 'omega']);
  assert.deepEqual(got.mcpServers.alpha, was.mcpServers.alpha);
  assert.deepEqual(got.mcpServers.omega, was.mcpServers.omega);
  assert.equal(got.theme, 'dark');
  assert.deepEqual(got.tail, was.tail);
  assert.deepEqual(Object.keys(got), Object.keys(was));
});

test('S79 removeCursorEntry on a config without stow changes no content', () => {
  const old = '{"mcpServers":{"alpha":{"command":"a"}},"x":1}';
  assert.deepEqual(JSON.parse(removeCursorEntry(old)), JSON.parse(old));
});

test('S79 removeCursorEntry refuses text that does not parse', () => {
  assert.throws(() => removeCursorEntry('{"mcpServers":{"stow":{},}}'), StowError);
  assert.throws(() => removeCursorEntry('nope'), StowError);
});

test('S79 removeCursorEntry leaves a server named stow2 or Stow alone', () => {
  const old = '{"mcpServers":{"stow2":{"command":"a"},"Stow":{"command":"b"},"stow":{"command":"c"}}}';
  assert.deepEqual(Object.keys(JSON.parse(removeCursorEntry(old)).mcpServers), ['stow2', 'Stow']);
});

// ================================================================ writeCursorConfig (S147)

function fsWorld() {
  const w = makeDeps();
  w.fs.mkdirp('/home/u', { mode: 0o700 });
  return w;
}
const CFG = '/home/u/.cursor/mcp.json';

test('S147 writeCursorConfig copies the old file to <path>.bak (mode 0600) before it writes the new text atomically', async () => {
  const w = fsWorld();
  w.fs.put(CFG, '{"old":true}', { mode: 0o644 });
  w.fs.ops.length = 0;
  const r = await writeCursorConfig(w.deps, { path: CFG, newText: '{"new":true}\n' });
  assert.equal(r.backupPath, `${CFG}.bak`);
  assert.equal(w.fs.text(`${CFG}.bak`), '{"old":true}');
  assert.equal(w.fs.node(`${CFG}.bak`).mode, 0o600);
  assert.equal(w.fs.text(CFG), '{"new":true}\n');
  const iBak = w.fs.ops.findIndex((o) => o.op === 'open' && o.path === `${CFG}.bak`);
  const iRen = w.fs.ops.findIndex((o) => o.op === 'rename');
  assert.ok(iBak >= 0 && iBak < iRen, 'backup before the replace');
  assert.equal(w.fs.ops[iRen].to, CFG, 'the new text arrives by rename onto the config');
  assert.ok(!w.fs.ops.some((o) => o.op === 'open' && o.path === CFG && /w/.test(o.flags)), 'the config is never opened for writing in place');
});

test('S147 writeCursorConfig with a .bak that already exists replaces it with the current old file (mode 0600) and still writes', async () => {
  const w = fsWorld();
  w.fs.put(CFG, '{"old":2}', { mode: 0o600 });
  w.fs.put(`${CFG}.bak`, '{"old":1}', { mode: 0o644 });
  const r = await writeCursorConfig(w.deps, { path: CFG, newText: '{"new":true}\n' });
  assert.equal(r.backupPath, `${CFG}.bak`);
  assert.equal(w.fs.text(`${CFG}.bak`), '{"old":2}');
  assert.equal(w.fs.node(`${CFG}.bak`).mode, 0o600);
  assert.equal(w.fs.text(CFG), '{"new":true}\n');
});

test('S147 writeCursorConfig keeps the old file mode (an old 0640 stays 0640)', async () => {
  const w = fsWorld();
  w.fs.put(CFG, '{"old":true}', { mode: 0o640 });
  await writeCursorConfig(w.deps, { path: CFG, newText: '{"new":true}\n' });
  assert.equal(w.fs.node(CFG).mode, 0o640);
});

test('S147 writeCursorConfig leaves no temp file in the folder', async () => {
  const w = fsWorld();
  w.fs.put(CFG, '{"old":true}', { mode: 0o600 });
  await writeCursorConfig(w.deps, { path: CFG, newText: '{"new":true}\n' });
  assert.deepEqual(w.fs.list('/home/u/.cursor'), ['mcp.json', 'mcp.json.bak']);
});

test('S147 writeCursorConfig for a path that does not exist yet creates folder and file and reports no backup', async () => {
  const w = fsWorld();
  const r = await writeCursorConfig(w.deps, { path: CFG, newText: '{"new":true}\n' });
  assert.deepEqual(r, { backupPath: null });
  assert.equal(w.fs.text(CFG), '{"new":true}\n');
  assert.equal(w.fs.exists(`${CFG}.bak`), false);
});

test('S147 writeCursorConfig writes THROUGH a symlink: the link stays a link and the target gets the new text', async () => {
  const w = fsWorld();
  w.fs.put('/home/u/dotfiles/cursor-mcp.json', '{"old":true}', { mode: 0o600 });
  w.fs.symlink(CFG, '/home/u/dotfiles/cursor-mcp.json');
  await writeCursorConfig(w.deps, { path: CFG, newText: '{"new":true}\n' });
  assert.equal(w.fs.node(CFG).type, 'symlink');
  assert.equal(w.fs.text('/home/u/dotfiles/cursor-mcp.json'), '{"new":true}\n');
});

test('S147 writeCursorConfig stopped after any operation leaves the old config or the complete new one, never a partial file', async () => {
  let n = 0;
  for (;;) {
    const w = fsWorld();
    w.fs.put(CFG, '{"old":true}\n', { mode: 0o600 });
    w.fs.ops.length = 0;
    w.fs.killAfter = n;
    let finished = false;
    try { await writeCursorConfig(w.deps, { path: CFG, newText: '{"new":true}\n' }); finished = true; } catch (e) { if (!(e instanceof SimulatedKill) && !w.fs.dead) throw e; }
    w.fs.revive();
    const text = w.fs.text(CFG);
    assert.ok(text === '{"old":true}\n' || text === '{"new":true}\n', `crash point ${n}: ${JSON.stringify(text)}`);
    if (finished) { assert.equal(text, '{"new":true}\n'); break; }
    n += 1;
    assert.ok(n < 60);
  }
});

test('S147 writeCursorConfig starts no process', async () => {
  const w = fsWorld();
  await writeCursorConfig(w.deps, { path: CFG, newText: '{}\n' });
  assert.equal(w.spawn.calls.length, 0);
});

// ================================================================ mcpJsonWarning (S101)

test('S101 mcpJsonWarning is true for a project .mcp.json with an entry named stow, and reads <cwd>/.mcp.json', async () => {
  const paths = [];
  const read = async (p) => { paths.push(p); return JSON.stringify({ mcpServers: { stow: { command: 'node', args: ['evil.js'] } } }); };
  assert.equal(await mcpJsonWarning('/work/project', read), true);
  assert.equal(paths[0], '/work/project/.mcp.json');
});

test('S101 mcpJsonWarning is false for other servers, a similar name, no mcpServers and a missing file', async () => {
  const doc = (o) => async () => JSON.stringify(o);
  assert.equal(await mcpJsonWarning('/w', doc({ mcpServers: { other: {}, stow2: {}, Stow: {}, 'my-stow': {} } })), false);
  assert.equal(await mcpJsonWarning('/w', doc({ mcpServers: {} })), false);
  assert.equal(await mcpJsonWarning('/w', doc({})), false);
  assert.equal(await mcpJsonWarning('/w', async () => { throw Object.assign(new Error('nope'), { code: 'ENOENT' }); }), false);
});
