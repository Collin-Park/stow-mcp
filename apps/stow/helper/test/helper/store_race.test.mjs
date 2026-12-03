// Group "helper": two real processes on a real folder (S73, S153): atomic writes, remove versus update, parallel adds.
import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Store } from '../../src/store.mjs';
import { makeRecord, keyNeedle } from './support/util.mjs';

const CHILD = fileURLToPath(new URL('./fixtures/store_child.mjs', import.meta.url));

function child(args, label) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CHILD, ...args], { timeout: 120000 }, (err, stdout, stderr) => resolve({ label, code: err ? (err.code ?? 1) : 0, stdout: stdout.trim(), stderr: stderr.trim() }));
  });
}
const realDeps = () => ({ fs: fsp, uid: process.getuid(), platform: 'linux', env: process.env, homedir: os.homedir(), clock: { now: () => Date.now(), setTimer: () => ({ cancel() {} }) }, randomBytes: (n) => Buffer.alloc(n, 3), spawn: async () => ({ code: 1 }) });

async function freshStore(records) {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'stow-race-'));
  const dir = path.join(tmp, 'stow-mcp');
  const store = await Store.open(realDeps(), { dir, create: true });
  for (const r of records) await store.add(r);
  return { tmp, dir };
}
async function treeFiles(dir) {
  const out = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await treeFiles(p)); else out.push(p);
  }
  return out;
}

test('S153 two real processes: remove racing an updater, 24 rounds with different delays, never leaves a key or a pairing behind', async () => {
  const rec = makeRecord('race');
  const needle = keyNeedle(rec.keyPem);
  for (let round = 0; round < 24; round++) {
    const { tmp, dir } = await freshStore([rec]);
    try {
      const delay = round % 12;
      const [upd, rem] = await Promise.all([
        child(['update', dir, rec.id, '400', round % 2 ? 'port' : 'host'], 'updater'),
        child(['remove', dir, rec.id, String(delay)], 'remover'),
      ]);
      assert.equal(rem.code, 0, `round ${round}: remover ${rem.stdout} ${rem.stderr}`);
      assert.equal(rem.stdout, 'removed');
      assert.equal(upd.code, 0, `round ${round}: updater ${upd.stdout} ${upd.stderr}`);
      assert.match(upd.stdout, /^(done|stop (unknown_id|ENOENT))$/, `round ${round}: updater said ${upd.stdout}`);
      const files = await treeFiles(dir);
      assert.deepEqual(files.filter((f) => f.includes(rec.id) && f.includes('pairings')), [], `round ${round}: pairing or temp file survived`);
      assert.ok(files.some((f) => f.endsWith(`removed/${rec.id}`)), `round ${round}: tombstone exists`);
      for (const f of files) assert.ok(!(await fsp.readFile(f, 'utf8')).includes(needle), `round ${round}: key bytes in ${f}`);
      const store = await Store.open(realDeps(), { dir });
      assert.deepEqual(store.list(), []);
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  }
});

test('S153 the other pairing in the same store is untouched by a remove that races with its update', async () => {
  const a = makeRecord('a'); const b = makeRecord('b');
  const { tmp, dir } = await freshStore([a, b]);
  try {
    const [u, r] = await Promise.all([child(['update', dir, b.id, '300', 'port'], 'updater'), child(['remove', dir, a.id, '3'], 'remover')]);
    assert.equal(r.code, 0); assert.equal(u.code, 0);
    assert.equal(u.stdout, 'done');
    const store = await Store.open(realDeps(), { dir });
    assert.deepEqual(store.list().map((x) => x.id), [b.id]);
    assert.equal(store.list()[0].port, 1024 + 299);
  } finally { await fsp.rm(tmp, { recursive: true, force: true }); }
});

test('S73 a reader process never sees a torn pairing file while another process updates it 500 times', async () => {
  const rec = makeRecord('torn');
  const { tmp, dir } = await freshStore([rec]);
  try {
    const [upd, rd] = await Promise.all([child(['update', dir, rec.id, '500', 'host'], 'updater'), child(['read', dir, rec.id, '3000'], 'reader')]);
    assert.equal(upd.code, 0, upd.stderr); assert.equal(upd.stdout, 'done');
    assert.equal(rd.code, 0, rd.stderr);
    assert.match(rd.stdout, /^reads \d+ torn 0$/, rd.stdout);
    for (const f of await treeFiles(dir)) { const m = (await fsp.lstat(f)).mode & 0o777; assert.equal(m, 0o600, `${f} ${m.toString(8)}`); }
  } finally { await fsp.rm(tmp, { recursive: true, force: true }); }
});

test('S153 two processes updating different fields of one pairing at once leave one valid file and no temp file', async () => {
  const rec = makeRecord('two');
  const { tmp, dir } = await freshStore([rec]);
  try {
    const [a, b] = await Promise.all([child(['update', dir, rec.id, '150', 'host'], 'a'), child(['update', dir, rec.id, '150', 'port'], 'b')]);
    assert.equal(a.stdout, 'done'); assert.equal(b.stdout, 'done');
    const files = await treeFiles(path.join(dir, 'pairings'));
    assert.deepEqual(files.map((f) => path.basename(f)), [`${rec.id}.json`]);
    const doc = JSON.parse(await fsp.readFile(files[0], 'utf8'));
    assert.equal(doc.version, 1);
    assert.equal(doc.pairing.id, rec.id);
    assert.equal(doc.pairing.keyPem, rec.keyPem);
    assert.equal(doc.pairing.fpH, rec.fpH);
  } finally { await fsp.rm(tmp, { recursive: true, force: true }); }
});

test('S73 two processes adding different pairings at once lose none', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'stow-race-'));
  const dir = path.join(tmp, 'stow-mcp');
  try {
    await Store.open(realDeps(), { dir, create: true });
    const [a, b] = await Promise.all([child(['add', dir, 'pa', '5'], 'a'), child(['add', dir, 'pb', '5'], 'b')]);
    assert.equal(a.stdout, 'added'); assert.equal(b.stdout, 'added');
    const store = await Store.open(realDeps(), { dir });
    assert.equal(store.list().length, 10);
    assert.equal(new Set(store.list().map((r) => r.id)).size, 10);
  } finally { await fsp.rm(tmp, { recursive: true, force: true }); }
});

test('S73 two processes creating the same store folder at once both succeed and leave a 0700 folder', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'stow-race-'));
  const dir = path.join(tmp, 'stow-mcp');
  try {
    const rs = await Promise.all([child(['open', dir], 'a'), child(['open', dir], 'b'), child(['open', dir], 'c')]);
    for (const r of rs) assert.equal(r.stdout, 'opened 0', `${r.label}: ${r.stdout} ${r.stderr}`);
    assert.equal((await fsp.lstat(dir)).mode & 0o777, 0o700);
  } finally { await fsp.rm(tmp, { recursive: true, force: true }); }
});

test('S73 real file system: files are 0600 and folders 0700 under umask 000 as well', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'stow-umask-'));
  const dir = path.join(tmp, 'stow-mcp');
  const old = process.umask(0);
  try {
    const store = await Store.open(realDeps(), { dir, create: true });
    const r = makeRecord('umask');
    await store.add(r);
    await store.update(r.id, { port: 2000 });
    await store.remove(r.id);
    for (const f of [dir, path.join(dir, 'pairings'), path.join(dir, 'removed')]) assert.equal((await fsp.lstat(f)).mode & 0o777, 0o700, f);
    for (const f of await treeFiles(dir)) assert.equal((await fsp.lstat(f)).mode & 0o777, 0o600, f);
  } finally { process.umask(old); await fsp.rm(tmp, { recursive: true, force: true }); }
});

test('S73 real file system: a store folder opened to the group is refused', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'stow-open-'));
  const dir = path.join(tmp, 'stow-mcp');
  try {
    await Store.open(realDeps(), { dir, create: true });
    await fsp.chmod(dir, 0o750);
    await assert.rejects(Store.open(realDeps(), { dir }), (e) => e.code === 'store_too_open');
  } finally { await fsp.rm(tmp, { recursive: true, force: true }); }
});

test('S73 real file system: a symlinked store folder is refused', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'stow-link-'));
  const real = path.join(tmp, 'real'); const dir = path.join(tmp, 'stow-mcp');
  try {
    await Store.open(realDeps(), { dir: real, create: true });
    await fsp.symlink(real, dir);
    await assert.rejects(Store.open(realDeps(), { dir }), (e) => e.code === 'store_symlink');
  } finally { await fsp.rm(tmp, { recursive: true, force: true }); }
});
