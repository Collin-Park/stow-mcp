// Group "helper": store (api-link-v1 6.3, spec 2.9, 2.10, 4.4). Rules S36 (store half), S72, S73, S153, S155, S44.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Store, storeDir, resolveStoreRoot } from '../../src/store.mjs';
import { StowError } from '../../src/errors.mjs';
import { C } from '../../src/constants.mjs';
import { FakeFs, SimulatedKill } from './support/fs.mjs';
import { makeDeps, newStoreWorld, plantPairing, plantRoot, plantTombstone, plantTemp, ROOT } from './support/misc.mjs';
import { makeRecord, makeShortIdTwins, keyNeedle, shortIdOf, b64u, longIdOf } from './support/util.mjs';

const code = (c) => (e) => e instanceof StowError && e.code === c;
const open = (w, o = {}) => Store.open(w.deps, { dir: ROOT, ...o });
const norm = (p) => p.replaceAll('\\', '/');

// ---------------------------------------------------------------- storeDir (S73)

test('S73 storeDir darwin is ~/Library/Application Support/stow-mcp', () => {
  const { deps } = makeDeps({ deps: { platform: 'darwin', homedir: '/Users/u' } });
  assert.equal(storeDir(deps), '/Users/u/Library/Application Support/stow-mcp');
});

test('S73 storeDir darwin ignores XDG_STATE_HOME', () => {
  const { deps } = makeDeps({ deps: { platform: 'darwin', homedir: '/Users/u', env: { XDG_STATE_HOME: '/elsewhere' } } });
  assert.equal(storeDir(deps), '/Users/u/Library/Application Support/stow-mcp');
});

test('S73 storeDir linux uses XDG_STATE_HOME when set', () => {
  const { deps } = makeDeps({ deps: { platform: 'linux', env: { XDG_STATE_HOME: '/x/state' } } });
  assert.equal(storeDir(deps), '/x/state/stow-mcp');
});

test('S73 storeDir linux falls back to ~/.local/state when XDG_STATE_HOME is unset or empty', () => {
  for (const env of [{}, { XDG_STATE_HOME: '' }]) {
    const { deps } = makeDeps({ deps: { platform: 'linux', homedir: '/home/u', env } });
    assert.equal(storeDir(deps), '/home/u/.local/state/stow-mcp', JSON.stringify(env));
  }
});

test('S73 storeDir win32 is %LOCALAPPDATA%\\stow-mcp and never %APPDATA% (Roaming)', () => {
  const { deps } = makeDeps({ deps: { platform: 'win32', homedir: 'C:\\Users\\u', uid: null, env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', APPDATA: 'C:\\Users\\u\\AppData\\Roaming' } } });
  assert.equal(norm(storeDir(deps)), 'C:/Users/u/AppData/Local/stow-mcp');
});

test('S73 storeDir never points at ~/.config or a Roaming folder on any platform', () => {
  for (const platform of ['darwin', 'linux', 'win32']) {
    const { deps } = makeDeps({ deps: { platform, homedir: '/home/u', uid: platform === 'win32' ? null : 1000, env: { LOCALAPPDATA: 'C:\\L', APPDATA: 'C:\\R', XDG_CONFIG_HOME: '/cfg' } } });
    const d = norm(storeDir(deps));
    assert.ok(!d.includes('.config') && !d.includes('Roaming') && !d.includes('/cfg') && !d.startsWith('C:/R'), `${platform}: ${d}`);
    assert.ok(d.endsWith('/stow-mcp'), d);
  }
});

// ---------------------------------------------------------------- resolveStoreRoot (S155)

function copyWorld(extra = {}) {
  const w = makeDeps({ deps: { ...extra } });
  return w;
}

test('S155 a script that is not a private copy takes the platform root, source platform', async () => {
  for (const scriptPath of ['/pkg/bin/stow-mcp.mjs', '/x/node_modules/stow-mcp/bin/stow-mcp.mjs', '/x/app/bin/stow-mcp.mjs', '/x/other/0.1.0/bin/stow-mcp.mjs', '/x/app/0.1.0/src/stow-mcp.mjs', '/x/app/0.1.0/bin/other.mjs']) {
    const { deps } = copyWorld({ scriptPath, homedir: '/home/u' });
    assert.deepEqual(await resolveStoreRoot(deps), { root: '/home/u/.local/state/stow-mcp', source: 'platform' }, scriptPath);
  }
});

test('S155 a script at <root>/app/<version>/bin/stow-mcp.mjs takes <root> (three directories up), source copy', async () => {
  const { deps, fs } = copyWorld({ scriptPath: '/opt/stow-root/app/0.1.0/bin/stow-mcp.mjs' });
  fs.put('/opt/stow-root/app/0.1.0/bin/stow-mcp.mjs', 'x');
  assert.deepEqual(await resolveStoreRoot(deps), { root: '/opt/stow-root', source: 'copy' });
});

test('S155 a copy inside the platform root raises no error (same folder)', async () => {
  const { deps, fs } = copyWorld({ scriptPath: '/home/u/.local/state/stow-mcp/app/0.1.0/bin/stow-mcp.mjs' });
  plantRoot(fs, '/home/u/.local/state/stow-mcp');
  fs.put('/home/u/.local/state/stow-mcp/app/0.1.0/bin/stow-mcp.mjs', 'x');
  assert.deepEqual(await resolveStoreRoot(deps), { root: '/home/u/.local/state/stow-mcp', source: 'copy' });
});

test('S155 a copy whose root differs from an EXISTING platform root throws store_root_mismatch', async () => {
  const { deps, fs } = copyWorld({ scriptPath: '/opt/stow-root/app/0.1.0/bin/stow-mcp.mjs', env: { XDG_STATE_HOME: '/planted' } });
  fs.put('/opt/stow-root/app/0.1.0/bin/stow-mcp.mjs', 'x');
  plantRoot(fs, '/planted/stow-mcp');
  await assert.rejects(() => resolveStoreRoot(deps), code('store_root_mismatch'));
});

test('S155 a platform root that does not exist cannot mismatch', async () => {
  const { deps, fs } = copyWorld({ scriptPath: '/opt/stow-root/app/0.1.0/bin/stow-mcp.mjs', env: { XDG_STATE_HOME: '/planted' } });
  fs.put('/opt/stow-root/app/0.1.0/bin/stow-mcp.mjs', 'x');
  assert.deepEqual(await resolveStoreRoot(deps), { root: '/opt/stow-root', source: 'copy' });
});

test('S155 a platform root that is a symlink to the copy root is the same root (realpath compare)', async () => {
  const { deps, fs } = copyWorld({ scriptPath: '/opt/stow-root/app/0.1.0/bin/stow-mcp.mjs', env: { XDG_STATE_HOME: '/planted' } });
  fs.put('/opt/stow-root/app/0.1.0/bin/stow-mcp.mjs', 'x');
  fs.symlink('/planted/stow-mcp', '/opt/stow-root');
  assert.deepEqual(await resolveStoreRoot(deps), { root: '/opt/stow-root', source: 'copy' });
});

test('S155 an alias such as /var versus /private/var is the same root', async () => {
  const { deps, fs } = copyWorld({ scriptPath: '/private/var/u/state/stow-mcp/app/0.1.0/bin/stow-mcp.mjs', env: { XDG_STATE_HOME: '/var/u/state' } });
  fs.put('/private/var/u/state/stow-mcp/app/0.1.0/bin/stow-mcp.mjs', 'x');
  fs.symlink('/var', '/private/var');
  assert.deepEqual(await resolveStoreRoot(deps), { root: '/private/var/u/state/stow-mcp', source: 'copy' });
});

test('S155 darwin: a platform root made through another home folder that exists and differs is a mismatch', async () => {
  const { deps, fs } = copyWorld({ platform: 'darwin', homedir: '/Users/planted', scriptPath: '/Users/real/Library/Application Support/stow-mcp/app/0.1.0/bin/stow-mcp.mjs' });
  fs.put('/Users/real/Library/Application Support/stow-mcp/app/0.1.0/bin/stow-mcp.mjs', 'x');
  plantRoot(fs, '/Users/planted/Library/Application Support/stow-mcp');
  await assert.rejects(() => resolveStoreRoot(deps), code('store_root_mismatch'));
});

// ---------------------------------------------------------------- Store.open: creation and refusals (S73)

test('S73 open of a missing folder without create gives an empty store and writes nothing', async () => {
  const w = newStoreWorld();
  const store = await open(w);
  assert.deepEqual(store.list(), []);
  assert.deepEqual(store.notices, []);
  assert.equal(w.fs.exists(ROOT), false);
  assert.deepEqual(w.fs.ops.filter((o) => ['open', 'mkdir', 'rename', 'rm', 'writeFile'].includes(o.op)), []);
});

test('S73 open with create makes the folder with mode 0700', async () => {
  const w = newStoreWorld();
  await open(w, { create: true });
  assert.equal(w.fs.node(ROOT).type, 'dir');
  assert.equal(w.fs.node(ROOT).mode, 0o700);
  for (const m of w.fs.opsOf('mkdir')) assert.equal(m.mode, 0o700, `mkdir ${m.path}`);
});

test('S73 every directory the store creates has mode 0700 and every file mode 0600, with umask 000', async () => {
  const w = newStoreWorld();
  const store = await open(w, { create: true });
  await store.add(makeRecord('a'));
  await store.update(makeRecord('a').id, { port: 5 });
  await store.remove(makeRecord('a').id);
  const under = (p) => p === ROOT || p.startsWith(`${ROOT}/`);
  for (const [p, n] of w.fs.nodes) {
    if (!under(p)) continue;
    assert.equal(n.mode, n.type === 'dir' ? 0o700 : 0o600, `${p} mode ${n.mode.toString(8)}`);
  }
});

test('S73 every file is created with flag wx and mode 0600 in the creating call, and never chmod-ed', async () => {
  const w = newStoreWorld();
  const store = await open(w, { create: true });
  await store.add(makeRecord('a'));
  await store.update(makeRecord('a').id, { host: '10.1.1.1' });
  await store.remove(makeRecord('a').id);
  const opens = w.fs.opsOf('open').filter((o) => o.path.startsWith(`${ROOT}/`));
  assert.ok(opens.length >= 3, 'temp file of add, temp file of update, tombstone');
  for (const o of opens) {
    assert.match(o.flags, /x/, `open ${o.path} flags ${o.flags}`);
    assert.equal(o.mode, 0o600, `open ${o.path} mode`);
  }
  assert.deepEqual(w.fs.chmodCalls, []);
});

test('S73 open refuses a folder with any group or other bit (store_too_open)', async () => {
  for (const mode of [0o750, 0o705, 0o770, 0o707, 0o777, 0o755, 0o701]) {
    const w = newStoreWorld();
    plantRoot(w.fs);
    w.fs.setMode(ROOT, mode);
    await assert.rejects(() => open(w), code('store_too_open'), mode.toString(8));
  }
});

test('S73 open refuses a folder owned by another user (store_wrong_owner)', async () => {
  for (const owner of [0, 4242]) {
    const w = newStoreWorld();
    plantRoot(w.fs);
    w.fs.setOwner(ROOT, owner);
    await assert.rejects(() => open(w), code('store_wrong_owner'), String(owner));
  }
});

test('S73 open refuses when the store folder is a symlink (store_symlink), also one that points at a good folder', async () => {
  const w = newStoreWorld();
  plantRoot(w.fs, '/data/real');
  w.fs.symlink(ROOT, '/data/real');
  await assert.rejects(() => open(w), code('store_symlink'));
});

test('S73 open refuses a symlinked pairings folder, removed folder and pairing file', async () => {
  for (const make of [
    (w) => { plantRoot(w.fs); w.fs.nodes.delete(`${ROOT}/pairings`); w.fs.mkdirp('/data/other', { mode: 0o700 }); w.fs.symlink(`${ROOT}/pairings`, '/data/other'); },
    (w) => { plantRoot(w.fs); w.fs.nodes.delete(`${ROOT}/removed`); w.fs.mkdirp('/data/other', { mode: 0o700 }); w.fs.symlink(`${ROOT}/removed`, '/data/other'); },
    (w) => { const r = makeRecord('a'); plantRoot(w.fs); w.fs.put('/data/elsewhere.json', JSON.stringify({ version: 1, pairing: r }), { mode: 0o600 }); w.fs.symlink(`${ROOT}/pairings/${r.id}.json`, '/data/elsewhere.json'); },
  ]) {
    const w = newStoreWorld();
    make(w);
    await assert.rejects(() => open(w), code('store_symlink'));
  }
});

test('S73 open refuses a pairing file with a group or other bit (store_too_open)', async () => {
  for (const mode of [0o644, 0o640, 0o620, 0o604, 0o666, 0o660]) {
    const w = newStoreWorld();
    plantPairing(w.fs, makeRecord('a'), { mode });
    await assert.rejects(() => open(w), code('store_too_open'), mode.toString(8));
  }
});

test('S73 open refuses a pairing file owned by another user (store_wrong_owner)', async () => {
  const w = newStoreWorld();
  plantPairing(w.fs, makeRecord('a'), { uid: 0 });
  await assert.rejects(() => open(w), code('store_wrong_owner'));
});

test('S73 open refuses loose modes of the pairings and removed folders', async () => {
  for (const sub of ['pairings', 'removed']) {
    const w = newStoreWorld();
    plantRoot(w.fs);
    w.fs.setMode(`${ROOT}/${sub}`, 0o755);
    await assert.rejects(() => open(w), code('store_too_open'), sub);
  }
});

test('S73 on win32 mode bits mean nothing: a 0666 folder and a foreign uid null are accepted', async () => {
  const w = newStoreWorld({ deps: { platform: 'win32', uid: null, env: { SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\L' } } });
  plantPairing(w.fs, makeRecord('a'), { mode: 0o666 });
  w.fs.setMode(ROOT, 0o666);
  w.fs.setOwner(ROOT, 0);
  const store = await open(w);
  assert.equal(store.list().length, 1);
});

test('S73 on win32 creating the store runs icacls by absolute path, with no shell, BEFORE any file is written', async () => {
  const w = newStoreWorld({ deps: { platform: 'win32', uid: null, env: { SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\L' } } });
  const opsAtCall = [];
  const spawnFn = w.deps.spawn;
  w.deps.spawn = async (file, args, opts) => { opsAtCall.push(w.fs.opsOf('open').length); return spawnFn(file, args, opts); };
  const store = await open(w, { create: true });
  await store.add(makeRecord('a'));
  assert.ok(w.spawn.calls.length >= 1, 'icacls was run');
  const call = w.spawn.calls[0];
  assert.match(call.file.replaceAll('/', '\\'), /^[A-Za-z]:\\.*\\System32\\icacls\.exe$/i, call.file);
  assert.ok(call.args.some((a) => String(a).includes(ROOT) || String(a).includes('stow-mcp')), 'the folder is an argument');
  assert.notEqual(call.opts?.shell, true);
  assert.equal(opsAtCall[0], 0, 'no file was opened before icacls ran');
  for (const c of w.spawn.calls) assert.ok(!/cmd(\.exe)?$/i.test(c.file), 'no cmd.exe');
});

// ---------------------------------------------------------------- Store.open: corrupt, leftovers (S36, S153)

const CORRUPT = {
  'not json': () => '{nope',
  'json array': () => '[]',
  'json null': () => 'null',
  'version 2': (r) => JSON.stringify({ version: 2, pairing: r }),
  'no version': (r) => JSON.stringify({ pairing: r }),
  'no pairing': () => JSON.stringify({ version: 1 }),
  'pairing is a string': () => JSON.stringify({ version: 1, pairing: 'x' }),
  'missing keyPem': (r) => { const { keyPem, ...rest } = r; return JSON.stringify({ version: 1, pairing: rest }); },
  'missing host': (r) => { const { host, ...rest } = r; return JSON.stringify({ version: 1, pairing: rest }); },
  'port is a string': (r) => JSON.stringify({ version: 1, pairing: { ...r, port: '41234' } }),
  'port out of range': (r) => JSON.stringify({ version: 1, pairing: { ...r, port: 70000 } }),
  'id not 16 hex': (r) => JSON.stringify({ version: 1, pairing: { ...r, id: 'xyz' } }),
  'fpH wrong length': (r) => JSON.stringify({ version: 1, pairing: { ...r, fpH: b64u(Buffer.alloc(20)) } }),
  'fpP not base64url': (r) => JSON.stringify({ version: 1, pairing: { ...r, fpP: '++//' } }),
  'empty file': () => '',
};
for (const [name, body] of Object.entries(CORRUPT)) {
  test(`S73 a pairing file that is ${name} is store_corrupt and the store is not changed`, async () => {
    const w = newStoreWorld();
    const r = makeRecord('a');
    plantRoot(w.fs);
    w.fs.put(`${ROOT}/pairings/${r.id}.json`, body(r), { mode: 0o600 });
    const before = w.fs.snapshot();
    await assert.rejects(() => open(w), code('store_corrupt'));
    assert.deepEqual(w.fs.snapshot(), before, 'no regeneration, no deletion');
  });
}

test('S73 open loads active and untested pairings', async () => {
  const w = newStoreWorld();
  plantPairing(w.fs, makeRecord('a', { state: 'active' }));
  plantPairing(w.fs, makeRecord('b', { state: 'untested' }));
  const store = await open(w);
  assert.deepEqual(store.list().map((r) => r.state).sort(), ['active', 'untested']);
  assert.deepEqual(store.notices, []);
});

test('S36 a pairing file whose state is neither active nor untested is deleted with its key and a notice is recorded', async () => {
  const w = newStoreWorld();
  const bad = makeRecord('bad', { state: 'pending' });
  plantPairing(w.fs, bad);
  plantPairing(w.fs, makeRecord('good'));
  const store = await open(w);
  assert.deepEqual(store.list().map((r) => r.id), [makeRecord('good').id]);
  assert.equal(w.fs.exists(`${ROOT}/pairings/${bad.id}.json`), false);
  assert.deepEqual(w.fs.filesContaining(keyNeedle(bad.keyPem)), []);
  assert.deepEqual(store.notices, ['connect.leftover_deleted']);
});

test('S153 a pairing file that has a tombstone is not loaded and its file is deleted', async () => {
  const w = newStoreWorld();
  const r = makeRecord('a');
  plantPairing(w.fs, r);
  plantTombstone(w.fs, r.id);
  const store = await open(w);
  assert.deepEqual(store.list(), []);
  assert.equal(w.fs.exists(`${ROOT}/pairings/${r.id}.json`), false);
  assert.equal(w.fs.exists(`${ROOT}/removed/${r.id}`), true, 'the tombstone stays');
});

test('S153 temp files: older than 10 minutes are deleted at open, younger ones are kept', async () => {
  const w = newStoreWorld();
  const now = w.clock.now();
  plantRoot(w.fs);
  const a = makeRecord('a'); const b = makeRecord('b'); const c = makeRecord('c');
  plantTemp(w.fs, a.id, '0123456789abcdef', 'old', { mtimeMs: now - C.tempMaxAgeMs - 1 });
  plantTemp(w.fs, b.id, 'fedcba9876543210', 'young', { mtimeMs: now - C.tempMaxAgeMs + 1 });
  plantTemp(w.fs, c.id, '1111111111111111', 'fresh', { mtimeMs: now });
  await open(w);
  assert.equal(w.fs.exists(`${ROOT}/pairings/${a.id}.json.0123456789abcdef.tmp`), false);
  assert.equal(w.fs.exists(`${ROOT}/pairings/${b.id}.json.fedcba9876543210.tmp`), true);
  assert.equal(w.fs.exists(`${ROOT}/pairings/${c.id}.json.1111111111111111.tmp`), true);
});

test('S153 a temp file of a tombstoned id is deleted at open whatever its age', async () => {
  const w = newStoreWorld();
  const r = makeRecord('a'); const other = makeRecord('b');
  plantTombstone(w.fs, r.id);
  plantTemp(w.fs, r.id, '0123456789abcdef', keyNeedle(r.keyPem), { mtimeMs: w.clock.now() });
  plantTemp(w.fs, other.id, 'aaaaaaaaaaaaaaaa', 'other', { mtimeMs: w.clock.now() });
  await open(w);
  assert.equal(w.fs.exists(`${ROOT}/pairings/${r.id}.json.0123456789abcdef.tmp`), false);
  assert.equal(w.fs.exists(`${ROOT}/pairings/${other.id}.json.aaaaaaaaaaaaaaaa.tmp`), true, 'a young temp file of another id is kept');
});

test('S153 a temp file is never loaded as a pairing', async () => {
  const w = newStoreWorld();
  const r = makeRecord('a');
  plantRoot(w.fs);
  plantTemp(w.fs, r.id, '0123456789abcdef', JSON.stringify({ version: 1, pairing: r }), { mtimeMs: w.clock.now() });
  const store = await open(w);
  assert.deepEqual(store.list(), []);
});

// ---------------------------------------------------------------- list, describe, resolve (S72, S44)

test('S72 list returns copies: changing a returned record does not change the store', async () => {
  const w = newStoreWorld();
  plantPairing(w.fs, makeRecord('a'));
  const store = await open(w);
  const first = store.list();
  first[0].host = '6.6.6.6';
  first.pop();
  assert.equal(store.list().length, 1);
  assert.equal(store.list()[0].host, '192.168.1.23');
});

test('S72 describe numbers pairings from 1 in list order and holds no key and no certificate', async () => {
  const w = newStoreWorld();
  const recs = [makeRecord('a', { createdAt: '2026-11-01T10:00:00.000Z' }), makeRecord('b', { createdAt: '2026-11-02T10:00:00.000Z', lastUsedAt: '2026-11-20T08:30:00.000Z', state: 'untested', phoneLabel: 'Pixel 10', host: '10.0.0.7', port: 5555 })];
  for (const r of recs) plantPairing(w.fs, r);
  const store = await open(w);
  const d = store.describe();
  const list = store.list();
  assert.equal(d.length, 2);
  d.forEach((row, i) => {
    assert.equal(row.n, i + 1);
    assert.equal(row.id, list[i].id);
    assert.equal(row.shortId, shortIdOf(Buffer.from(list[i].fpH, 'base64url')));
    assert.equal(row.phoneId, shortIdOf(Buffer.from(list[i].fpP, 'base64url')));
    assert.equal(row.phoneLabel, list[i].phoneLabel);
    assert.equal(row.state, list[i].state);
    assert.equal(row.lastUsedAt, list[i].lastUsedAt);
    assert.equal(row.address, `${list[i].host}:${list[i].port}`);
  });
  const dump = JSON.stringify(d);
  for (const r of recs) {
    assert.ok(!dump.includes(keyNeedle(r.keyPem)), 'no key');
    assert.ok(!dump.includes(keyNeedle(r.certPem)), 'no helper certificate');
    assert.ok(!dump.includes(keyNeedle(r.phoneCertPem)), 'no phone certificate');
    assert.ok(!dump.includes('BEGIN'), 'no PEM block');
  }
});

// the vectors file: selectors (S72, S44)
const VECTORS = JSON.parse(readFileSync(new URL('../../../vectors/link-v1.json', import.meta.url), 'utf8'));

async function vectorStore() {
  const w = newStoreWorld();
  VECTORS.selectors.pairings.forEach((p, i) => {
    const fpH = Buffer.from(p.fpH, 'hex');
    plantPairing(w.fs, makeRecord(`v${i}`, { fpHBytes: fpH, createdAt: `2026-11-0${i + 1}T10:00:00.000Z` }));
  });
  return { w, store: await open(w) };
}

for (const c of VECTORS.selectors.cases.filter((x) => x.cmd === 'remove')) {
  test(`S72 vector ${c.id}: Store.resolve(${JSON.stringify(c.argv)})`, async () => {
    const { store } = await vectorStore();
    const [selector, ...extra] = c.argv;
    assert.equal(Store.isListNumber(selector, extra), c.listNumber, 'isListNumber');
    if (c.error) assert.throws(() => store.resolve(selector, extra), code(c.error));
    else assert.equal(store.resolve(selector, extra).id, c.pick);
  });
}

test('S72 vector pairings are listed in the numbering the vector gives', async () => {
  const { store } = await vectorStore();
  assert.deepEqual(store.list().map((r) => r.id), VECTORS.selectors.pairings.map((p) => p.long));
  assert.deepEqual(store.describe().map((d) => d.shortId), VECTORS.selectors.pairings.map((p) => p.short));
});

test('S72 isListNumber: 1 to 7 digits without a leading zero, and only without a second argument', () => {
  for (const s of ['1', '9', '10', '99', '1234567']) assert.equal(Store.isListNumber(s), true, s);
  for (const s of ['0', '01', '12345678', '', 'a', '1a', '-1', '1.5', '3f9ac012']) assert.equal(Store.isListNumber(s), false, s);
  assert.equal(Store.isListNumber('1', []), true);
  assert.equal(Store.isListNumber('1', ['c012']), false);
  assert.equal(Store.isListNumber('7a31', ['90bb']), false);
});

test('S72 an 8-digit short id made only of digits selects by short id, not by list number', async () => {
  const w = newStoreWorld();
  const fpH = Buffer.alloc(32, 7); Buffer.from('12345678', 'hex').copy(fpH, 0);
  plantPairing(w.fs, makeRecord('digits', { fpHBytes: fpH }));
  plantPairing(w.fs, makeRecord('other'));
  const store = await open(w);
  assert.equal(Store.isListNumber('12345678'), false);
  assert.equal(store.resolve('12345678').id, longIdOf(fpH));
  assert.equal(store.resolve('1234 5678').id, longIdOf(fpH));
});

test('S72 a short id shared by two pairings is ambiguous and two argv items work too', async () => {
  const w = newStoreWorld();
  const [a, b] = makeShortIdTwins();
  plantPairing(w.fs, a); plantPairing(w.fs, b);
  const store = await open(w);
  const short = shortIdOf(Buffer.from(a.fpH, 'base64url')).replace(' ', '');
  assert.throws(() => store.resolve(short), code('ambiguous_id'));
  assert.throws(() => store.resolve(short.slice(0, 4), [short.slice(4)]), code('ambiguous_id'));
  assert.equal(store.resolve(a.id).id, a.id);
  assert.equal(store.resolve(b.id).id, b.id);
});

test('S72 the same phone paired twice gives two records with different ids and the same phone id, both selectable', async () => {
  const w = newStoreWorld();
  const fpP = Buffer.alloc(32, 9);
  const a = makeRecord('p1', { fpPBytes: fpP }); const b = makeRecord('p2', { fpPBytes: fpP });
  plantPairing(w.fs, a); plantPairing(w.fs, b);
  const store = await open(w);
  const d = store.describe();
  assert.equal(d[0].phoneId, d[1].phoneId);
  assert.notEqual(d[0].id, d[1].id);
  assert.equal(store.resolve(a.id).id, a.id);
  assert.equal(store.resolve(b.id).id, b.id);
});

test('S72 resolve of text that is not an id form is unknown_id, never a prefix match', async () => {
  const w = newStoreWorld();
  const a = makeRecord('a');
  plantPairing(w.fs, a);
  const store = await open(w);
  const long = a.id;
  for (const s of [long.slice(0, 4), long.slice(0, 7), long.slice(0, 12), `${long}00`, long.toUpperCase().replace(/[A-F]/g, 'Z'), 'x', '', ' ', `${long.slice(0, 8)} ${long.slice(8)}`]) {
    assert.throws(() => store.resolve(s), code('unknown_id'), JSON.stringify(s));
  }
});

// ---------------------------------------------------------------- add (S153, S73)

test('S73 add writes {"version":1,"pairing":record} to pairings/<id>.json with mode 0600', async () => {
  const w = newStoreWorld();
  const store = await open(w, { create: true });
  const r = makeRecord('a');
  await store.add(r);
  const file = `${ROOT}/pairings/${r.id}.json`;
  assert.deepEqual(JSON.parse(w.fs.text(file)), { version: 1, pairing: r });
  assert.equal(w.fs.node(file).mode, 0o600);
  assert.deepEqual(store.list(), [r]);
  assert.deepEqual((await open(w)).list(), [r]);
});

test('S153 add writes a temp file <id>.json.<16 hex from randomBytes>.tmp, fsyncs it, then renames it over the pairing file', async () => {
  const w = newStoreWorld();
  const calls = [];
  const rb = w.deps.randomBytes;
  w.deps.randomBytes = (n) => { const b = rb(n); calls.push(Buffer.from(b).toString('hex')); return b; };
  const store = await open(w, { create: true });
  const r = makeRecord('a');
  w.fs.ops.length = 0;
  await store.add(r);
  const opens = w.fs.opsOf('open');
  assert.equal(opens.length, 1, 'one file created');
  const tmp = opens[0].path;
  assert.match(tmp, new RegExp(`^${ROOT}/pairings/${r.id}\\.json\\.[0-9a-f]{16}\\.tmp$`));
  assert.ok(calls.includes(tmp.match(/\.json\.([0-9a-f]{16})\.tmp$/)[1]), 'the 16 hex come from deps.randomBytes');
  const kinds = w.fs.ops.map((o) => o.op);
  assert.ok(kinds.indexOf('sync') > kinds.indexOf('open'), 'fsync after the create');
  assert.ok(kinds.indexOf('rename') > kinds.indexOf('sync'), 'rename after the fsync');
  const ren = w.fs.opsOf('rename');
  assert.equal(ren.length, 1);
  assert.equal(ren[0].path, tmp);
  assert.equal(ren[0].to, `${ROOT}/pairings/${r.id}.json`);
  assert.equal(w.fs.exists(tmp), false, 'no temp file left');
  assert.ok(!w.fs.opsOf('open').some((o) => o.path === `${ROOT}/pairings/${r.id}.json`), 'the final file is never opened for writing directly');
});

test('S153 add refuses an id that already has a pairing file (id_collision) and leaves the old file', async () => {
  const w = newStoreWorld();
  const r = makeRecord('a');
  plantPairing(w.fs, r);
  const store = await open(w);
  const before = w.fs.snapshot();
  await assert.rejects(() => store.add({ ...r, host: '9.9.9.9' }), code('id_collision'));
  assert.deepEqual(w.fs.snapshot(), before);
});

test('S153 add refuses an id that has a tombstone (id_collision) and creates no pairing file', async () => {
  const w = newStoreWorld();
  const r = makeRecord('a');
  plantTombstone(w.fs, r.id);
  const store = await open(w);
  await assert.rejects(() => store.add(r), code('id_collision'));
  assert.equal(w.fs.exists(`${ROOT}/pairings/${r.id}.json`), false);
  assert.deepEqual(w.fs.filesContaining(keyNeedle(r.keyPem)), []);
});

test('S153 add does not need the removed folder to exist', async () => {
  const w = newStoreWorld();
  const store = await open(w, { create: true });
  w.fs.nodes.delete(`${ROOT}/removed`);
  await store.add(makeRecord('a'));
  assert.equal(store.list().length, 1);
});

// ---------------------------------------------------------------- update (S153)

test('S153 update changes only host, port, lastUsedAt and state and rewrites through temp + rename with mode 0600', async () => {
  const w = newStoreWorld();
  const r = makeRecord('a');
  plantPairing(w.fs, r);
  const store = await open(w);
  w.fs.ops.length = 0;
  await store.update(r.id, { host: '10.9.9.9', port: 5000, lastUsedAt: '2026-11-29T01:02:03.000Z', state: 'untested' });
  const file = `${ROOT}/pairings/${r.id}.json`;
  assert.deepEqual(JSON.parse(w.fs.text(file)), { version: 1, pairing: { ...r, host: '10.9.9.9', port: 5000, lastUsedAt: '2026-11-29T01:02:03.000Z', state: 'untested' } });
  assert.equal(w.fs.node(file).mode, 0o600);
  assert.equal(w.fs.opsOf('rename').length, 1);
  assert.ok(!w.fs.opsOf('open').some((o) => o.path === file), 'final file never opened for writing');
  assert.deepEqual(w.fs.files(`${ROOT}/pairings`), [file], 'no temp left');
  assert.equal(store.list()[0].host, '10.9.9.9');
});

test('S153 update with a partial patch keeps the other mutable fields', async () => {
  const w = newStoreWorld();
  const r = makeRecord('a', { lastUsedAt: '2026-11-10T00:00:00.000Z' });
  plantPairing(w.fs, r);
  const store = await open(w);
  await store.update(r.id, { port: 6000 });
  const got = store.list()[0];
  assert.deepEqual(got, { ...r, port: 6000 });
});

test('S153 update of an unknown id throws unknown_id and creates no file', async () => {
  const w = newStoreWorld();
  const store = await open(w, { create: true });
  const before = w.fs.snapshot();
  await assert.rejects(() => store.update('0123456789abcdef', { port: 1 }), code('unknown_id'));
  assert.deepEqual(w.fs.snapshot(), before);
});

test('S153 update reads the file fresh: two Store objects never write one another\'s copy', async () => {
  const w = newStoreWorld();
  const r = makeRecord('a');
  plantPairing(w.fs, r);
  const a = await open(w); const b = await open(w);
  await a.update(r.id, { host: '10.1.1.1' });
  await b.update(r.id, { port: 7777 });
  const got = JSON.parse(w.fs.text(`${ROOT}/pairings/${r.id}.json`)).pairing;
  assert.equal(got.host, '10.1.1.1', 'the first writer\'s change survives');
  assert.equal(got.port, 7777);
});

test('S153 update after remove throws unknown_id and never brings the pairing back', async () => {
  const w = newStoreWorld();
  const r = makeRecord('a');
  plantPairing(w.fs, r);
  const store = await open(w);
  await store.remove(r.id);
  await assert.rejects(() => store.update(r.id, { port: 1 }), code('unknown_id'));
  assert.equal(w.fs.exists(`${ROOT}/pairings/${r.id}.json`), false);
  assert.deepEqual(w.fs.filesContaining(keyNeedle(r.keyPem)), []);
});

test('S153 update after a remove made by ANOTHER Store object (tombstone on disk) throws unknown_id', async () => {
  const w = newStoreWorld();
  const r = makeRecord('a');
  plantPairing(w.fs, r);
  const a = await open(w); const b = await open(w);
  await a.remove(r.id);
  await assert.rejects(() => b.update(r.id, { port: 1 }), code('unknown_id'));
  assert.equal(w.fs.exists(`${ROOT}/pairings/${r.id}.json`), false);
});

test('S153 a rename that lands after a concurrent remove is undone by the tombstone check (no key comes back)', async () => {
  const w = newStoreWorld();
  const r = makeRecord('a');
  plantPairing(w.fs, r);
  const store = await open(w);
  let fired = false;
  w.fs.hooks.before = (op, p) => {
    if (op === 'rename' && !fired && p.includes('.json.') && p.endsWith('.tmp')) { fired = true; w.fs.put(`${ROOT}/removed/${r.id}`, '', { mode: 0o600 }); }
  };
  await assert.rejects(() => store.update(r.id, { port: 1 }), code('unknown_id'));
  assert.ok(fired, 'the hook ran');
  assert.equal(w.fs.exists(`${ROOT}/pairings/${r.id}.json`), false);
  assert.deepEqual(w.fs.filesContaining(keyNeedle(r.keyPem)), []);
});

test('S153 a remove that happens between the read and the write of an update does not come back', async () => {
  const w = newStoreWorld();
  const r = makeRecord('a');
  plantPairing(w.fs, r);
  const store = await open(w);
  let fired = false;
  w.fs.hooks.before = (op, p) => {
    if (op === 'open' && !fired && p.endsWith('.tmp')) {
      fired = true;
      w.fs.put(`${ROOT}/removed/${r.id}`, '', { mode: 0o600 });
      w.fs.nodes.delete(`${ROOT}/pairings/${r.id}.json`);
    }
  };
  await assert.rejects(() => store.update(r.id, { port: 1 }), code('unknown_id'));
  assert.equal(w.fs.exists(`${ROOT}/pairings/${r.id}.json`), false);
  assert.deepEqual(w.fs.filesContaining(keyNeedle(r.keyPem)), []);
});

// ---------------------------------------------------------------- remove (S153, S72)

test('S153 remove creates the empty tombstone (wx, 0600) BEFORE it unlinks the pairing file', async () => {
  const w = newStoreWorld();
  const r = makeRecord('a');
  plantPairing(w.fs, r);
  const store = await open(w);
  w.fs.ops.length = 0;
  await store.remove(r.id);
  const tomb = `${ROOT}/removed/${r.id}`;
  const iTomb = w.fs.ops.findIndex((o) => o.op === 'open' && o.path === tomb);
  const iRm = w.fs.ops.findIndex((o) => o.op === 'rm' && o.path === `${ROOT}/pairings/${r.id}.json`);
  assert.ok(iTomb >= 0 && iRm >= 0 && iTomb < iRm, `tombstone ${iTomb} before unlink ${iRm}`);
  assert.match(w.fs.ops[iTomb].flags, /x/);
  assert.equal(w.fs.ops[iTomb].mode, 0o600);
  assert.equal(w.fs.node(tomb).data.length, 0);
  assert.equal(w.fs.node(tomb).mode, 0o600);
  assert.equal(w.fs.exists(`${ROOT}/pairings/${r.id}.json`), false);
});

test('S153 remove deletes every temp file of that id, including one that holds the key, and no temp of another id', async () => {
  const w = newStoreWorld();
  const r = makeRecord('a'); const o = makeRecord('b');
  plantPairing(w.fs, r); plantPairing(w.fs, o);
  plantTemp(w.fs, r.id, '0123456789abcdef', JSON.stringify({ version: 1, pairing: r }), { mtimeMs: w.clock.now() });
  plantTemp(w.fs, r.id, 'fedcba9876543210', 'x', { mtimeMs: w.clock.now() });
  plantTemp(w.fs, o.id, '1111111111111111', 'keep me', { mtimeMs: w.clock.now() });
  const store = await open(w);
  await store.remove(r.id);
  assert.deepEqual(w.fs.filesContaining(keyNeedle(r.keyPem)), []);
  assert.deepEqual(w.fs.list(`${ROOT}/pairings`).filter((n) => n.startsWith(r.id)), []);
  assert.equal(w.fs.exists(`${ROOT}/pairings/${o.id}.json.1111111111111111.tmp`), true);
  assert.equal(w.fs.exists(`${ROOT}/pairings/${o.id}.json`), true);
});

test('S153 after remove the pairing is not listed, not loaded again and its id cannot be added again', async () => {
  const w = newStoreWorld();
  const r = makeRecord('a'); const o = makeRecord('b');
  plantPairing(w.fs, r); plantPairing(w.fs, o);
  const store = await open(w);
  await store.remove(r.id);
  assert.deepEqual(store.list().map((x) => x.id), [o.id]);
  assert.deepEqual((await open(w)).list().map((x) => x.id), [o.id]);
  await assert.rejects(() => store.add(r), code('id_collision'));
});

test('S153 only uninstall deletes a tombstone: open, list, add, update and remove never rm one', async () => {
  const w = newStoreWorld();
  const r = makeRecord('a'); const o = makeRecord('b');
  plantPairing(w.fs, r); plantPairing(w.fs, o);
  const store = await open(w);
  await store.remove(r.id);
  await store.update(o.id, { port: 9 });
  await store.add(makeRecord('c'));
  await open(w);
  assert.ok(!w.fs.opsOf('rm').some((x) => x.path === `${ROOT}/removed/${r.id}`), 'no rm of the tombstone');
  assert.equal(w.fs.exists(`${ROOT}/removed/${r.id}`), true);
});

// ---------------------------------------------------------------- crash points (S36, S153)

/** Run `action(store)` with the process dying after n operations; returns the number of operations used and whether it finished. */
async function crashAt(w, n, action) {
  const store = await open(w);
  w.fs.ops.length = 0;
  w.fs.killAfter = n;
  let finished = false;
  try { await action(store); finished = true; } catch (e) { if (!(e instanceof SimulatedKill) && !(e instanceof StowError)) { /* any error after the process died is part of the kill */ if (!w.fs.dead) throw e; } }
  const used = w.fs.ops.length;
  w.fs.revive();
  return { used, finished };
}

test('S153 remove stopped after any operation: either nothing happened or the pairing is gone and no key stays on disk', async () => {
  let n = 0;
  for (;;) {
    const w = newStoreWorld();
    const r = makeRecord('a');
    plantPairing(w.fs, r);
    plantTemp(w.fs, r.id, '0123456789abcdef', JSON.stringify({ version: 1, pairing: r }), { mtimeMs: w.clock.now() });
    const { finished } = await crashAt(w, n, (s) => s.remove(r.id));
    const tombstone = w.fs.exists(`${ROOT}/removed/${r.id}`);
    w.clock._now += 60_000; // one minute later: the next start of the helper
    const store = await open(w);
    if (tombstone) {
      assert.deepEqual(store.list(), [], `crash point ${n}: tombstone exists, so the pairing must not load`);
      assert.deepEqual(w.fs.filesContaining(keyNeedle(r.keyPem)), [], `crash point ${n}: no file may hold the key`);
    } else {
      assert.deepEqual(store.list().map((x) => x.id), [r.id], `crash point ${n}: no tombstone, the pairing is untouched`);
    }
    if (finished) { assert.ok(n >= 3, 'tombstone create, unlink, temp cleanup are separate operations'); break; }
    n += 1;
    assert.ok(n < 80, 'remove must finish');
  }
});

test('S36 add stopped after any operation leaves a complete pairing or no key on disk after the temp age passes', async () => {
  let n = 0;
  for (;;) {
    const w = newStoreWorld();
    const r = makeRecord('a');
    await open(w, { create: true });
    const { finished } = await crashAt(w, n, (s) => s.add(r));
    w.clock._now += C.tempMaxAgeMs + 1000;
    const store = await open(w);
    const file = `${ROOT}/pairings/${r.id}.json`;
    if (w.fs.exists(file)) {
      assert.deepEqual(JSON.parse(w.fs.text(file)), { version: 1, pairing: r }, `crash point ${n}: the file is complete`);
      assert.equal(w.fs.node(file).mode, 0o600);
      assert.deepEqual(store.list(), [r]);
    } else {
      assert.deepEqual(store.list(), []);
      assert.deepEqual(w.fs.filesContaining(keyNeedle(r.keyPem)), [], `crash point ${n}: no key bytes anywhere`);
    }
    if (finished) break;
    n += 1;
    assert.ok(n < 80);
  }
});

test('S36 update stopped after any operation leaves the old file or the complete new file, never a partial one', async () => {
  let n = 0;
  for (;;) {
    const w = newStoreWorld();
    const r = makeRecord('a');
    plantPairing(w.fs, r);
    const { finished } = await crashAt(w, n, (s) => s.update(r.id, { host: '10.4.4.4', lastUsedAt: '2026-11-29T00:00:00.000Z' }));
    const file = `${ROOT}/pairings/${r.id}.json`;
    const got = JSON.parse(w.fs.text(file));
    const oldDoc = { version: 1, pairing: r };
    const newDoc = { version: 1, pairing: { ...r, host: '10.4.4.4', lastUsedAt: '2026-11-29T00:00:00.000Z' } };
    assert.ok(JSON.stringify(got) === JSON.stringify(oldDoc) || JSON.stringify(got) === JSON.stringify(newDoc), `crash point ${n}: neither old nor new`);
    assert.equal(w.fs.node(file).mode, 0o600);
    w.clock._now += C.tempMaxAgeMs + 1000;
    await open(w);
    if (finished) { assert.deepEqual(got, newDoc); break; }
    n += 1;
    assert.ok(n < 80);
  }
});

// ---------------------------------------------------------------- appDir

test('S101 appDir is <dir>/app/<version>', async () => {
  const w = newStoreWorld();
  const store = await open(w, { create: true });
  assert.equal(store.appDir('0.1.0'), `${ROOT}/app/0.1.0`);
  assert.equal(store.appDir('1.22.3'), `${ROOT}/app/1.22.3`);
});
