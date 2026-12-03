// Group "pairing": checker v1.5, connect after the pairing is finished (spec S175). Written from review finding N4 (node-robust):
// once the pairing finished, the signal handlers of `connect` stayed registered and did nothing, so SIGINT and SIGTERM were
// swallowed while the replace or the AI-client question waited. The phone is the independent double of support/phone.mjs over
// real loopback TLS, exactly as in connect_replace.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runConnect } from '../../src/connect.mjs';
import { makeEnv, RealPhone, parsePayload } from './support/connect_env.mjs';
import { makeRecord, shortIdOf } from '../helper/support/util.mjs';

function seedPairing(env, rec) {
  const dir = path.join(env.storeDir, 'pairings');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(env.storeDir, 0o700); fs.chmodSync(dir, 0o700);
  fs.writeFileSync(path.join(dir, `${rec.id}.json`), `${JSON.stringify({ version: 1, pairing: rec })}\n`, { mode: 0o600 });
}

/** Pairs one phone and leaves the questions after the pairing unanswered; returns the connect promise and the phone. */
async function pairAndWaitForQuestion(env, label, opts, question) {
  const p = runConnect(env.deps, opts).catch((e) => ({ threw: e }));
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
  await env.until(() => question.test(env.text()), `the question ${question}`);
  return { p, phone };
}

const fire = (env, sig) => { for (const h of [...env.handlers]) if (h.sig === sig) h.cb(); };
const ends = (p, ms) => Promise.race([p.then(() => true), new Promise((r) => setTimeout(() => r(false), ms))]);

for (const sig of ['SIGTERM', 'SIGINT']) {
  test(`S175 ${sig} while the replace question waits ends connect within 2 s`, { timeout: 60000 }, async () => {
    const env = makeEnv(`n4-replace-${sig}`);
    try {
      seedPairing(env, makeRecord('n4-old', { phoneLabel: 'Test Phone', lastUsedAt: '2026-11-12T08:00:00.000Z' }));
      const { p, phone } = await pairAndWaitForQuestion(env, `n4-${sig}`, { client: 'other' }, /Replace Test Phone[^\n]*\[y\/N\]/);
      fire(env, sig);
      const ended = await ends(p, 2000);
      await phone.stop();
      assert.equal(ended, true, `connect swallowed ${sig} while the question waited:\n${env.all().slice(-400)}`);
    } finally { env.cleanup(); }
  });

  test(`S175 ${sig} while the AI-client config question waits ends connect within 2 s`, { timeout: 60000 }, async () => {
    const env = makeEnv(`n4-config-${sig}`);
    try {
      const { p, phone } = await pairAndWaitForQuestion(env, `n4c-${sig}`, { client: 'cursor' }, /Write this\? \[y\/N\]/);
      fire(env, sig);
      const ended = await ends(p, 2000);
      await phone.stop();
      assert.equal(ended, true, `connect swallowed ${sig} while the question waited:\n${env.all().slice(-400)}`);
    } finally { env.cleanup(); }
  });
}

const afterLastPrompt = (env) => { const t = env.text(); return t.slice(t.lastIndexOf('\n> ') + 3); };

// ---------------------------------------------------------------- S185 what is told when the AI client was not configured (helper-product F5)
test('S185 a declined AI-client config: the closing text says the client is not configured yet and shows the entry again', { timeout: 60000 }, async () => {
  const env = makeEnv('f5-declined');
  try {
    const { p, phone } = await pairAndWaitForQuestion(env, 'f5', { client: 'cursor' }, /Write this\? \[y\/N\]/);
    env.stdin.push('n\n');
    assert.equal(await p, 0, env.all());
    await phone.stop();
    const tail = afterLastPrompt(env);
    assert.ok(/not (yet )?(added|configured|written|set up)/i.test(tail), `the owner is not told that nothing was configured:\n${tail}`);
    assert.ok(tail.includes('mcpServers'), `the entry to add is not repeated after the answer:\n${tail}`);
  } finally { env.cleanup(); }
});

// ---------------------------------------------------------------- S185 the replace answer names the phone that went (helper-product F11)
test('S185 replace answered y: the text after the answer names the removed pairing by its short id (two phones can share a label)', { timeout: 60000 }, async () => {
  const env = makeEnv('f11-replace');
  try {
    const old = makeRecord('f11-old', { phoneLabel: 'Test Phone', lastUsedAt: '2026-11-12T08:00:00.000Z' });
    seedPairing(env, old);
    const { p, phone } = await pairAndWaitForQuestion(env, 'f11', { client: 'other' }, /Replace Test Phone[^\n]*\[y\/N\]/);
    env.stdin.push('y\n');
    assert.equal(await p, 0, env.all());
    await phone.stop();
    const t = env.text();
    const tail = t.slice(t.lastIndexOf('[y/N]') + 5);
    assert.ok(tail.includes(shortIdOf(Buffer.from(old.fpH, 'base64url'))), `the removed pairing is not named:\n${tail}`);
  } finally { env.cleanup(); }
});
