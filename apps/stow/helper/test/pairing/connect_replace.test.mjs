// S37 (spec 2.10, api 7.2): a new pairing never replaces or deletes an old one silently. When an earlier pairing with a similar
// phone label exists, `connect` asks "Replace <label> (last used <date>)? [y/N]" (`connect.replace_ask`); a "no" (n, an empty line)
// keeps both; only "y" removes the old one, through the normal remove path (tombstone first). A clearly different label asks nothing.
// The spec does not say WHEN in the flow the question comes; the test answers it whenever it appears and looks at the end state,
// so every order is fine. The phone is the independent double of support/phone.mjs, over real loopback TLS.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runConnect } from '../../src/connect.mjs';
import { makeEnv, RealPhone, snapshotTree, parsePayload } from './support/connect_env.mjs';
import { makeRecord } from '../helper/support/util.mjs';

/** Writes one pairing file the way the store does (dir 0700, file 0600), before `connect` runs. */
function seedPairing(env, rec) {
  const dir = path.join(env.storeDir, 'pairings');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(env.storeDir, 0o700); fs.chmodSync(dir, 0o700);
  fs.writeFileSync(path.join(dir, `${rec.id}.json`), `${JSON.stringify({ version: 1, pairing: rec })}\n`, { mode: 0o600 });
}
const files = (env) => env.pairingFiles().filter((f) => f.endsWith('.json'));
const tombstones = (env) => { try { return fs.readdirSync(path.join(env.storeDir, 'removed')).sort(); } catch { return []; } };

/** Answers every `[y/N]` question by `answer(questionText)`; returns the questions it saw and a stop function. */
function answerer(env, answer) {
  const asked = []; let seen = 0;
  const iv = setInterval(() => {
    const text = env.text();
    const qs = [...text.matchAll(/([^\n]*\[y\/N\])/g)];
    while (seen < qs.length) { const q = qs[seen][1]; seen++; asked.push(q); env.stdin.push(`${answer(q)}\n`); }
  }, 10);
  return { asked, stop: () => clearInterval(iv) };
}

/** The whole pairing, forward, with the owner answering the replace question by `answerReplace`. */
async function pairOnce(env, label, answerReplace) {
  const ans = answerer(env, (q) => (/^.*Replace /.test(q) ? answerReplace : 'n'));
  try {
    const p = runConnect(env.deps, { client: 'other' }).catch((e) => ({ threw: e }));
    const payload = await Promise.race([env.qrSeen, p.then((r) => { throw new Error(`runConnect ended before the QR: ${JSON.stringify(r)}\n${env.all()}`); })]);
    const parsed = parsePayload(payload);
    const phone = new RealPhone(env, label);
    phone.scan(payload);
    assert.equal(await phone.dial(parsed.ip, parsed.port), true);
    await phone.hello();
    await phone.reveal();
    await phone.proof();
    await env.until(() => env.text().includes('Type the 6 digits shown on THAT phone'), 'the phone prompt');
    env.stdin.push(`${phone.sp.code}\n`);
    phone.allow();
    const confirm = await phone.next();
    assert.equal(confirm.t, 'confirm');
    const done = phone.sp.onConfirm(confirm);
    await phone.startSessionListener();
    phone.send(done);
    const exit = await Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`runConnect did not finish\n${env.all().slice(-800)}`)), 15000))]);
    await phone.stop();
    return { exit, asked: ans.asked };
  } finally { ans.stop(); }
}

const OLD = () => makeRecord('s37-old', { phoneLabel: 'Test Phone', lastUsedAt: '2026-11-12T08:00:00.000Z' });
const ASK = /^.*Replace Test Phone \(last used [^)]+\)\? \[y\/N\]$/;

for (const [name, answer] of [['n', 'n'], ['an empty line', ''], ['"no"', 'no']]) {
  test(`S37 an earlier pairing with the same phone label: connect asks "Replace Test Phone (last used ...)? [y/N]" once, and ${name} keeps BOTH pairings, the old file byte for byte, with no tombstone`, { timeout: 60000 }, async () => {
    const env = makeEnv(`s37-keep-${name.length}`);
    try {
      const old = OLD();
      seedPairing(env, old);
      const before = snapshotTree(env.storeDir);
      const r = await pairOnce(env, `s37-${name.length}`, answer);
      assert.equal(r.exit, 0, env.all());
      const asked = r.asked.filter((q) => /Replace /.test(q));
      assert.equal(asked.length, 1, `asked once: ${JSON.stringify(r.asked)}`);
      assert.match(asked[0], ASK);
      assert.equal(files(env).length, 2, 'both pairings are in the store');
      assert.ok(files(env).includes(`${old.id}.json`), 'the old pairing stays');
      const oldNow = snapshotTree(env.storeDir)[`pairings/${old.id}.json`];
      assert.equal(oldNow, before[`pairings/${old.id}.json`], 'the old file is untouched byte for byte');
      assert.deepEqual(tombstones(env), [], 'nothing was removed');
      assert.match(env.text(), /Paired with Test Phone\. The link works\./);
    } finally { env.cleanup(); }
  });
}

test('S37 "y" replaces: the old pairing is removed through the normal remove path (its tombstone exists, its file is gone) and ONLY the new pairing is left', { timeout: 60000 }, async () => {
  const env = makeEnv('s37-yes');
  try {
    const old = OLD();
    seedPairing(env, old);
    const r = await pairOnce(env, 's37-yes', 'y');
    assert.equal(r.exit, 0, env.all());
    assert.equal(r.asked.filter((q) => /Replace /.test(q)).length, 1);
    assert.equal(files(env).length, 1);
    assert.ok(!files(env).includes(`${old.id}.json`), 'the old file is gone');
    assert.deepEqual(tombstones(env), [old.id], 'the old pairing has its tombstone (a removed key never comes back, S153)');
    const nowFile = JSON.parse(fs.readFileSync(path.join(env.storeDir, 'pairings', files(env)[0]), 'utf8')).pairing;
    assert.notEqual(nowFile.id, old.id, 'the new pairing has its own pairing id');
    assert.equal(nowFile.phoneLabel, 'Test Phone');
  } finally { env.cleanup(); }
});

test('S37 a clearly different phone label asks nothing: both pairings are kept and nothing is removed', { timeout: 60000 }, async () => {
  const env = makeEnv('s37-other');
  try {
    const other = makeRecord('s37-other', { phoneLabel: 'Pixel Tablet', lastUsedAt: '2026-11-12T08:00:00.000Z' });
    seedPairing(env, other);
    const r = await pairOnce(env, 's37-other', 'y');
    assert.equal(r.exit, 0, env.all());
    assert.deepEqual(r.asked.filter((q) => /Replace /.test(q)), [], 'no replace question');
    assert.equal(files(env).length, 2);
    assert.deepEqual(tombstones(env), []);
  } finally { env.cleanup(); }
});

test('S37 with no earlier pairing there is no replace question', { timeout: 60000 }, async () => {
  const env = makeEnv('s37-none');
  try {
    const r = await pairOnce(env, 's37-none', 'y');
    assert.equal(r.exit, 0, env.all());
    assert.deepEqual(r.asked.filter((q) => /Replace /.test(q)), [], 'nothing to replace');
    assert.equal(files(env).length, 1);
    assert.deepEqual(tombstones(env), []);
  } finally { env.cleanup(); }
});
