// Group "helper": v2.0.0 tighten T1, rule S206 (F4, REL-10): the files that the helper 0.1.0 writes are committed under
// test/golden_v1/ and read back through the REAL Store and the REAL config writer. The expected values are typed here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../../src/store.mjs';
import { StowError } from '../../src/errors.mjs';
import { removeCursorEntry, renderCursorDiff } from '../../src/config.mjs';
import { newStoreWorld, plantRoot, ROOT } from './support/misc.mjs';

const GOLDEN = fileURLToPath(new URL('../golden_v1/', import.meta.url));
const golden = (rel) => readFileSync(path.join(GOLDEN, rel), 'utf8');
const code = (c) => (e) => e instanceof StowError && e.code === c;

const A = Object.freeze({
  id: '459e3bbd830ac81c',
  fpH: 'RZ47vYMKyBxVwqsZxd2xSZDEGoG3gYF_5cf5Vqzp82Q',
  fpP: 'NRCLf3v8C8WWb-SWmyQmSiymgaYx6WTjEtuJJicZs_U',
  phoneCertPem: '-----BEGIN TEST CERTIFICATE (golden fixture)-----\nbgYUBle9OWPgcHy19T5bjb2SptboKQ1yXw9ErEE1AhI=\n-----END TEST CERTIFICATE (golden fixture)-----\n',
  certPem: '-----BEGIN TEST CERTIFICATE (golden fixture)-----\nc1f2LMPGJ9WBkfzOKDssWaSrwocpQJgUEuLADF+HWVo=\n-----END TEST CERTIFICATE (golden fixture)-----\n',
  keyPem: '-----BEGIN TEST KEY (golden fixture, not a secret)-----\nyOHhlYPEPrCE1/hmyBjwFnLnYYkJ3nkFeMqXykkjBwU=\n-----END TEST KEY (golden fixture, not a secret)-----\n',
  phoneLabel: 'Galaxy S22',
  host: '192.168.1.101',
  port: 49518,
  createdAt: '2026-11-20T09:30:00.000Z',
  lastUsedAt: '2026-11-28T07:15:00.000Z',
  state: 'active',
});
const B = Object.freeze({
  id: '2a6a7a88c6b22223',
  fpH: 'Kmp6iMayIiO3C9qRKJt2oRnj9izwG2Ta1ecg1JCmqG4',
  fpP: 'Nh-oG3yK14ttb8o1DXvJEhtczk0U7bb_d4Z_o2o3bVw',
  phoneCertPem: '-----BEGIN TEST CERTIFICATE (golden fixture)-----\nfjht4nNf83XMg8vqlOXy5m0UgZzCoabzGqN3h9kBjK8=\n-----END TEST CERTIFICATE (golden fixture)-----\n',
  certPem: '-----BEGIN TEST CERTIFICATE (golden fixture)-----\n2R5xYmAiBV5PC85hFmvHb5dybgSkeWUE50hrTtaIkys=\n-----END TEST CERTIFICATE (golden fixture)-----\n',
  keyPem: '-----BEGIN TEST KEY (golden fixture, not a secret)-----\nstNJyi5YkuSeoB/5/KxN4iHzX2/C52PhAgzcoHxnL4g=\n-----END TEST KEY (golden fixture, not a secret)-----\n',
  phoneLabel: 'Pixel 10',
  host: '192.168.1.12',
  port: 49600,
  createdAt: '2026-11-21T18:05:00.000Z',
  lastUsedAt: null,
  state: 'active',
});
const TOMB = '679448cd60c3a6fd';

/** The golden store folder in a fake file system: both live pairings and the tombstoned one with its tombstone. */
function goldenWorld({ withTomb = true, only } = {}) {
  const w = newStoreWorld();
  plantRoot(w.fs);
  for (const id of only ?? [A.id, B.id, ...(withTomb ? [TOMB] : [])]) w.fs.put(`${ROOT}/pairings/${id}.json`, golden(`pairings/${id}.json`), { mode: 0o600 });
  if (withTomb) w.fs.put(`${ROOT}/removed/${TOMB}`, golden(`removed/${TOMB}`), { mode: 0o600 });
  return w;
}
const open = (w) => Store.open(w.deps, { dir: ROOT });

// ---------------------------------------------------------------- the pairing files

test('S206 the golden pairing files load through the real Store: every one of the 12 fields of both pairings reads back', async () => {
  const store = await open(goldenWorld());
  const list = store.list();
  assert.equal(list.length, 2);
  assert.deepEqual(list.find((r) => r.id === A.id), { ...A });
  assert.deepEqual(list.find((r) => r.id === B.id), { ...B });
  assert.deepEqual(store.notices, []);
});

test('S206 the numbering of list follows createdAt: the older pairing is 1', async () => {
  const store = await open(goldenWorld());
  assert.deepEqual(store.describe().map((d) => [d.n, d.id, d.phoneLabel, d.state, d.address]), [
    [1, A.id, 'Galaxy S22', 'active', '192.168.1.101:49518'],
    [2, B.id, 'Pixel 10', 'active', '192.168.1.12:49600'],
  ]);
});

test('S206 a pairing with a tombstone is not listed, its file is deleted at open and the tombstone stays (S153)', async () => {
  const w = goldenWorld();
  assert.ok(w.fs.exists(`${ROOT}/pairings/${TOMB}.json`));
  const store = await open(w);
  assert.ok(!store.list().some((r) => r.id === TOMB));
  assert.equal(w.fs.exists(`${ROOT}/pairings/${TOMB}.json`), false);
  assert.equal(w.fs.exists(`${ROOT}/removed/${TOMB}`), true);
});

test('S206 the writer of today writes the golden bytes: add then update give exactly the committed files', async () => {
  const w = newStoreWorld();
  plantRoot(w.fs);
  const store = await open(w);
  await store.add({ ...A, lastUsedAt: null, state: 'untested' });
  await store.update(A.id, { state: 'active', lastUsedAt: A.lastUsedAt });
  await store.add({ ...B, state: 'untested' });
  await store.update(B.id, { state: 'active' });
  for (const id of [A.id, B.id]) assert.equal(await w.deps.fs.readFile(`${ROOT}/pairings/${id}.json`, 'utf8'), golden(`pairings/${id}.json`), id);
});

test('S206 remove writes the tombstone first and the golden tombstone is an empty file', async () => {
  const w = goldenWorld({ withTomb: false });
  const store = await open(w);
  await store.remove(B.id);
  assert.equal(await w.deps.fs.readFile(`${ROOT}/removed/${B.id}`, 'utf8'), golden(`removed/${TOMB}`));
  assert.equal(golden(`removed/${TOMB}`), '');
  assert.equal(w.fs.exists(`${ROOT}/pairings/${B.id}.json`), false);
  assert.deepEqual(store.list().map((r) => r.id), [A.id]);
});

// ---------------------------------------------------------------- the three bad inputs

test('S206 an extra key in the pairing object or at the top of the file is ignored: the record loads with its 12 fields', async () => {
  const doc = JSON.parse(golden(`pairings/${A.id}.json`));
  doc.pairing.futureField = { nested: [1, 2] };
  doc.generator = 'helper 0.9.0';
  const w = goldenWorld({ withTomb: false, only: [B.id] });
  w.fs.put(`${ROOT}/pairings/${A.id}.json`, `${JSON.stringify(doc)}\n`, { mode: 0o600 });
  const store = await open(w);
  assert.deepEqual(store.list().find((r) => r.id === A.id), { ...A });
});

test('S206 a newer unknown version (version 2) is refused with store_corrupt and not one byte of the folder changes', async () => {
  const doc = JSON.parse(golden(`pairings/${A.id}.json`));
  doc.version = 2;
  const w = goldenWorld({ withTomb: false, only: [B.id] });
  w.fs.put(`${ROOT}/pairings/${A.id}.json`, `${JSON.stringify(doc)}\n`, { mode: 0o600 });
  const before = w.fs.snapshot();
  await assert.rejects(() => open(w), code('store_corrupt'));
  assert.deepEqual(w.fs.snapshot(), before, 'no regeneration, no deletion of the key');
});

test('S206 a truncated file (cut at several places) and an empty file are store_corrupt, the folder is not changed, nothing crashes', async () => {
  const text = golden(`pairings/${A.id}.json`);
  for (const cut of [0, 1, 20, Math.floor(text.length / 2), text.length - 3]) {
    const w = goldenWorld({ withTomb: false, only: [B.id] });
    w.fs.put(`${ROOT}/pairings/${A.id}.json`, text.slice(0, cut), { mode: 0o600 });
    const before = w.fs.snapshot();
    await assert.rejects(() => open(w), code('store_corrupt'), `cut at ${cut}`);
    assert.deepEqual(w.fs.snapshot(), before, `cut at ${cut}`);
  }
});

// ---------------------------------------------------------------- the client config entry

const ENTRY = () => JSON.parse(golden('cursor_entry.json'));

test('S206 the golden client config holds the other servers and the unknown keys exactly as they were, and the stow entry of the golden entry', () => {
  const doc = JSON.parse(golden('cursor_mcp.json'));
  assert.deepEqual(Object.keys(doc), ['theme', 'mcpServers', 'extra']);
  assert.deepEqual(Object.keys(doc.mcpServers), ['files', 'zeta', 'stow']);
  assert.deepEqual(doc.mcpServers.files, { type: 'stdio', command: 'npx', args: ['-y', 'some-server'] });
  assert.deepEqual(doc.mcpServers.zeta, { url: 'https://example.com/mcp' });
  assert.deepEqual(doc.mcpServers.stow, { type: 'stdio', command: '/usr/local/bin/node', args: ['/Users/u/Library/Application Support/stow-mcp/app/0.1.0/bin/stow-mcp.mjs', 'run', '--pairing', A.id] });
  assert.deepEqual(doc.extra, [1, 2, 3]);
});

test('S206 renderCursorDiff of the golden config with the same entry gives the same bytes (nothing is reordered or lost)', () => {
  assert.equal(renderCursorDiff(golden('cursor_mcp.json'), ENTRY()).newText, golden('cursor_mcp.json'));
});

test('S206 renderCursorDiff replaces only mcpServers.stow: the other servers, their order and the unknown keys stay, the diff names the old and the new entry', () => {
  const next = { ...ENTRY(), args: [...ENTRY().args.slice(0, 3), '1111222233334444'] };
  const r = renderCursorDiff(golden('cursor_mcp.json'), next);
  const was = JSON.parse(golden('cursor_mcp.json'));
  const now = JSON.parse(r.newText);
  assert.deepEqual(Object.keys(now), Object.keys(was));
  assert.deepEqual(Object.keys(now.mcpServers), ['files', 'zeta', 'stow']);
  assert.deepEqual(now.mcpServers.files, was.mcpServers.files);
  assert.deepEqual(now.mcpServers.zeta, was.mcpServers.zeta);
  assert.deepEqual(now.extra, was.extra);
  assert.equal(now.mcpServers.stow.args[3], '1111222233334444');
  assert.ok(r.diff.includes(`- `) && r.diff.includes('1111222233334444') && r.diff.includes(A.id));
});

test('S206 removeCursorEntry takes out only stow: the golden config without its entry equals the config that has the other servers only', () => {
  const was = JSON.parse(golden('cursor_mcp.json'));
  const now = JSON.parse(removeCursorEntry(golden('cursor_mcp.json')));
  assert.deepEqual(Object.keys(now.mcpServers), ['files', 'zeta']);
  assert.deepEqual(now.theme, was.theme);
  assert.deepEqual(now.extra, was.extra);
});

test('S206 a config that is cut off or has another shape is refused with a plain sentence and is never rewritten', () => {
  const text = golden('cursor_mcp.json');
  assert.throws(() => renderCursorDiff(text.slice(0, 40), ENTRY()), code('usage'));
  assert.throws(() => renderCursorDiff('[]', ENTRY()), code('usage'));
  assert.throws(() => renderCursorDiff('{"mcpServers": 5}', ENTRY()), code('usage'));
});
