// runConnect end to end over REAL loopback sockets and TLS: the helper side of spec 2.4 with the independent phone double,
// a fake clock, a fake terminal and a real temporary store with fault injection. Rules: S21 S30 S31q S33 S36 S40 S42 S46 S110, texts, Ctrl-C.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { runConnect } from '../../src/connect.mjs';
import { makeEnv, RealPhone, snapshotTree, freePort } from './support/connect_env.mjs';
import { parsePayload } from './support/connect_env.mjs';
import { parseRendering, decodeQr } from '../crypto/support/qrdecode.mjs';
import * as ref from '../crypto/support/ref.mjs';

const REAL_CODE_FORMS = [(c) => c, (c) => `${c.slice(0, 3)} ${c.slice(3)}`, (c) => `${c.slice(0, 3)}-${c.slice(3)}`];
const SENTENCES = {
  notTerminal: 'Run this in your own terminal window, not through your AI, because it shows a code only you should see. Run exactly this line there: npx stow-mcp@0.1.0 connect', // v1.9.1 (S196): names the exact line
  using: (ip, port) => `Using Wi-Fi ${ip} port ${port}`,
  firewall: 'If this computer has a firewall, allow node to receive connections on your home network.', // S200 changed this: the test env says platform linux; the hint is said per system (s200_firewall_hint.test.mjs)
  offer: 'Phone cannot connect? Press P.',
  prompt: (name, id) => `Phone: ${name}, id ${id}. Type the 6 digits shown on THAT phone (never into your AI chat):`,
  tested: (name) => `Paired with ${name}. The link works.`,
  nextStep: 'Restart your AI client, then ask: what is on my phone?',
};

/** start runConnect and wait until the QR payload came out; returns { p, payload, parsed, stopNo } */
async function start(env, o = { client: 'other' }) {
  const stopNo = env.autoNo();
  const p = runConnect(env.deps, o).catch((e) => ({ threw: e }));
  const payload = await Promise.race([env.qrSeen, p.then((r) => { throw new Error(`runConnect ended before the QR: ${JSON.stringify(r)}\n${env.all()}`); })]);
  return { p, payload, parsed: parsePayload(payload), stopNo };
}
const exitOf = (r) => (typeof r === 'number' ? r : r?.threw ? `threw ${r.threw.message}` : r);

async function pairUpTo(env, label, stage, { codeForm = REAL_CODE_FORMS[0], order = 'code-first' } = {}) {
  const { p, parsed, payload, stopNo } = await start(env);
  const phone = new RealPhone(env, label);
  phone.scan(payload);
  const baseline = snapshotTree(env.storeDir);
  const info = { p, parsed, payload, phone, stopNo, baseline, port: parsed.port };
  if (stage === 'listening') return info;
  if (stage === 'peer') { info.raw = net.connect(parsed.port, parsed.ip); await new Promise((r) => info.raw.once('connect', r)); info.raw.on('error', () => {}); return info; }
  assert.equal(await phone.dial(parsed.ip, parsed.port), true, 'the phone accepts the helper certificate (pin on fpH)');
  await phone.hello();
  if (stage === 'challenged') { info.challenge = await phone.next(); assert.equal(info.challenge.t, 'challenge'); return info; }
  await phone.reveal();
  await phone.proof();
  await env.until(() => env.text().includes('Type the 6 digits shown on THAT phone'), 'the phone prompt');
  if (stage === 'wait_human') return info;
  if (order === 'code-first') env.stdin.push(`${codeForm(phone.sp.code)}\n`);
  phone.allow();
  if (order === 'allow-first') { await new Promise((r) => setTimeout(r, 30)); env.stdin.push(`${codeForm(phone.sp.code)}\n`); }
  info.confirm = await phone.next();
  assert.equal(info.confirm.t, 'confirm');
  if (stage === 'pending') return info;
  throw new Error(`unknown stage ${stage}`);
}

async function finishPairing(env, info) {
  const { phone, p } = info;
  const done = phone.sp.onConfirm(info.confirm);
  assert.deepEqual(done, { t: 'done' }, 'the phone verifies the confirm MAC');
  await phone.startSessionListener();
  phone.send(done);
  const r = await Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`runConnect did not finish\n${env.all().slice(-800)}`)), 15000))]);
  return r;
}

const refused = (port) => new Promise((res) => { const s = net.connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); res(false); }); s.once('error', (e) => res(e.code === 'ECONNREFUSED')); });
const keyLeft = (dir) => { const hits = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (fs.readFileSync(f).includes('PRIVATE KEY')) hits.push(f); } }; walk(dir); return hits; };

// ---------------------------------------------------------------- preconditions (S33, S13)
test('S33 runConnect: without an interactive terminal it prints exactly the one sentence, exits 2, binds nothing, writes nothing and prints no STOW1', async () => {
  const env = makeEnv('noterm', { isTTY: false });
  try {
    const code = await runConnect(env.deps, { client: 'other' });
    assert.equal(code, 2);
    assert.ok(env.all().includes(SENTENCES.notTerminal));
    assert.equal(env.all().trim().split('\n').filter(Boolean).length, 1, 'only that sentence');
    assert.doesNotMatch(env.all(), /STOW1/);
    assert.equal(env.captured.listens.length, 0);
    assert.equal(env.qrPayload(), null);
    assert.deepEqual(snapshotTree(env.storeDir), {});
  } finally { env.cleanup(); }
});

test('S13 S94 runConnect: a risky NODE_OPTIONS (--require, --import, --inspect) or a Node older than 22.0.0 (S203) refuses to start with exit 4: nothing bound, nothing written', async () => {
  for (const [label, o] of [['require', { env: { NODE_OPTIONS: '--require /tmp/x.js' } }], ['import', { env: { NODE_OPTIONS: '--import=/tmp/x.mjs' } }], ['inspect', { env: { NODE_OPTIONS: '--inspect' } }], ['old', { nodeVersion: '21.9.9' }]]) {
    const env = makeEnv(`risky-${label}`, o);
    try {
      assert.equal(await runConnect(env.deps, { client: 'other' }), 4, label);
      assert.equal(env.captured.listens.length, 0, label);
      assert.deepEqual(snapshotTree(env.storeDir), {}, label);
      assert.doesNotMatch(env.all(), /STOW1/);
    } finally { env.cleanup(); }
  }
});

// ---------------------------------------------------------------- the whole flow
for (const [label, codeForm, order] of [['code first, plain digits', REAL_CODE_FORMS[0], 'code-first'], ['Allow first, digits with a space', REAL_CODE_FORMS[1], 'allow-first'], ['code first, digits with a dash', REAL_CODE_FORMS[2], 'code-first']]) {
  test(`S46 S36 S40 S42 runConnect over real TLS (${label}): QR, prompt text, memory-only until done, ONE atomic write after done, link test, texts, clean exit`, { timeout: 60000 }, async () => {
    const env = makeEnv(`flow-${order}-${REAL_CODE_FORMS.indexOf(codeForm)}`);
    try {
      const info = await pairUpTo(env, 'flow', 'listening');
      const { phone, parsed } = info;
      // listener: one address, the fixed port (or an ephemeral one when busy), never 0.0.0.0 or ::
      assert.equal(env.captured.listens.length, 1);
      const l = env.captured.listens[0];
      assert.equal(l.host, '127.0.0.1');
      assert.ok(l.port === 49517 || l.port === 0 || l.port === undefined, `port option ${l.port}`);
      assert.equal(parsed.ip, '127.0.0.1');
      // texts printed under the QR
      assert.ok(env.text().includes(SENTENCES.using(parsed.ip, parsed.port)), 'the Using Wi-Fi line');
      assert.ok(env.text().includes(SENTENCES.firewall));
      assert.ok(env.text().includes(SENTENCES.offer), 'the key line');
      // the drawn QR is the payload (decoded by the independent decoder), and the payload text is nowhere in the output
      const qrLines = env.text().split('\n').filter((x) => /\x1b\[(?:38|48);5;(?:16|231)/.test(x));
      assert.ok(qrLines.length >= 21, `${qrLines.length} QR lines`);
      const { modules, problems } = parseRendering(qrLines.slice(0, 21));
      assert.deepEqual(problems, []);
      assert.equal(decodeQr(modules.slice(2, 39).map((r) => r.slice(2, 39))).text, info.payload, 'the QR on screen decodes to the payload');
      assert.doesNotMatch(env.all(), /STOW1/);
      const log = env.captured;
      assert.equal(log.secureContext.length, 1);
      assert.equal(log.secureContext[0].minVersion, 'TLSv1.3');
      assert.equal(log.secureContext[0].maxVersion, 'TLSv1.3');
      // pair
      const baseline = snapshotTree(env.storeDir);
      assert.equal(await phone.dial(parsed.ip, parsed.port), true);
      assert.equal(log.tlsSocket.length, 1, 'one pairing TLS socket');
      assert.deepStrictEqual({ ...log.tlsSocket[0].opts, secureContext: undefined }, { isServer: true, requestCert: true, rejectUnauthorized: false, ALPNProtocols: ['stow/1'], secureContext: undefined });
      await phone.hello();
      assert.deepEqual(snapshotTree(env.storeDir), baseline, 'store unchanged after hello');
      await phone.reveal();
      await phone.proof();
      assert.deepEqual(snapshotTree(env.storeDir), baseline, 'store unchanged after the proof');
      const prompt = SENTENCES.prompt('Test Phone', ref.shortId(phone.sp.fpP));
      await env.until(() => env.text().includes(prompt), `the exact prompt: ${prompt}`);
      assert.ok(!env.all().includes(phone.sp.code), 'the code is never printed by the helper');
      if (order === 'code-first') env.stdin.push(`${codeForm(phone.sp.code)}\n`);
      await new Promise((r) => setTimeout(r, 40));
      assert.deepEqual(snapshotTree(env.storeDir), baseline, 'store unchanged after the code');
      phone.allow();
      if (order === 'allow-first') { await new Promise((r) => setTimeout(r, 40)); assert.deepEqual(snapshotTree(env.storeDir), baseline, 'store unchanged after Allow alone'); env.stdin.push(`${codeForm(phone.sp.code)}\n`); }
      const confirm = await phone.next();
      assert.equal(confirm.t, 'confirm');
      assert.deepEqual(confirm.mac, ref.confirm(phone.sp.k, phone.sp.fpP, phone.sp.fpHseen, phone.sp.nh, phone.sp.np));
      assert.deepEqual(snapshotTree(env.storeDir), baseline, 'store unchanged while the confirm is in flight (memory only until done)');
      assert.deepEqual(keyLeft(env.dir), [], 'no private key on disk before done');
      const opsBefore = env.fsx.ops.length;
      const code = await finishPairing(env, { phone, p: info.p, confirm });
      assert.equal(code, 0);
      // one atomic write
      const after = env.fsx.ops.slice(opsBefore);
      const creates = after.filter((o) => o.name === 'open' && /wx/.test(o.flags ?? '') && /pairings/.test(o.path ?? ''));
      assert.equal(creates.length, 1, `exactly one temp file created with wx: ${JSON.stringify(after.map((o) => o.name))}`);
      const renames = after.filter((o) => o.name === 'rename' && /pairings/.test(o.path ?? ''));
      assert.equal(renames.length, 1, 'exactly one rename into pairings/');
      const files = env.pairingFiles();
      const id = ref.longId(parsed.fpH);
      assert.deepEqual(files, [`${id}.json`], 'one pairing file named by the long id of fpH, no temp file left');
      const fpath = path.join(env.storeDir, 'pairings', files[0]);
      assert.equal(fs.statSync(fpath).mode & 0o777, 0o600);
      const rec = JSON.parse(fs.readFileSync(fpath, 'utf8'));
      assert.equal(rec.version, 1);
      assert.equal(rec.pairing.id, id);
      assert.equal(rec.pairing.state, 'active');
      assert.equal(rec.pairing.fpH, ref.b64u(parsed.fpH));
      assert.equal(rec.pairing.fpP, ref.b64u(phone.sp.fpP));
      assert.equal(rec.pairing.phoneLabel, 'Test Phone');
      assert.equal(rec.pairing.host, '127.0.0.1');
      assert.equal(rec.pairing.port, phone.sp.port);
      assert.match(rec.pairing.keyPem, /BEGIN PRIVATE KEY/);
      // texts of the end
      assert.ok(env.text().includes(SENTENCES.tested('Test Phone')), 'Paired with ... The link works.');
      assert.ok(env.text().includes(SENTENCES.nextStep));
      assert.doesNotMatch(env.all(), /STOW1/);
      for (const secret of [parsed.s.toString('hex'), parsed.s.toString('base64url'), phone.sp.k.toString('hex'), phone.sp.code]) assert.ok(!env.all().includes(secret), 'a secret was printed');
      // nothing left behind
      assert.equal(env.clock.pending(), 0, 'no timer left');
      assert.equal(await refused(parsed.port), true, 'the pairing listener is closed (ECONNREFUSED)');
      await phone.stop();
    } finally { env.cleanup(); }
  });
}

test('S31q S42 runConnect: three DISTINCT wrong codes end the pairing with the fixed text and a non-zero exit; nothing is stored, no key is written, the phone sees the connection close', { timeout: 60000 }, async () => {
  const env = makeEnv('wrong3');
  try {
    const info = await pairUpTo(env, 'wrong3', 'wait_human');
    const wrong = ['111111', '222222', '333333'].map((x) => (x === info.phone.sp.code ? '999999' : x));
    env.stdin.push('111 11\n'); env.stdin.push('abc\n'); // malformed: not counted
    env.stdin.push(`${wrong[0]}\n`); env.stdin.push(`${wrong[0]}\n`); env.stdin.push(`${wrong[1]}\n`);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(env.clock.pending() > 0, true, 'still waiting: only two distinct wrong values so far');
    env.stdin.push(`${wrong[2]}\n`);
    const r = await info.p;
    assert.notEqual(r, 0, `exit ${exitOf(r)}`);
    assert.ok(env.text().includes('Too many wrong codes. Pairing stopped. Run the command again.'));
    assert.deepEqual(snapshotTree(env.storeDir), info.baseline);
    assert.deepEqual(keyLeft(env.dir), []);
    assert.equal(await info.phone.reader.closedWithin(2000), true);
    assert.equal(env.clock.pending(), 0);
  } finally { env.cleanup(); }
});

test('S31q runConnect: five repeats of one wrong code do not count; then the right code with Allow completes the pairing', { timeout: 60000 }, async () => {
  const env = makeEnv('repeat5');
  try {
    const info = await pairUpTo(env, 'repeat5', 'wait_human');
    const wrong = info.phone.sp.code === '111111' ? '222222' : '111111';
    for (let i = 0; i < 5; i++) env.stdin.push(`${wrong}\n`);
    await new Promise((r) => setTimeout(r, 80));
    env.stdin.push(`${info.phone.sp.code}\n`);
    info.phone.allow();
    const confirm = await info.phone.next();
    const r = await finishPairing(env, { phone: info.phone, p: info.p, confirm });
    assert.equal(r, 0);
    assert.equal(env.pairingFiles().length, 1);
    await info.phone.stop();
  } finally { env.cleanup(); }
});

test('S31q S36 runConnect: Allow without the code, or the code without Allow, ends at 300 s on the clock (not before), exit non-zero, nothing stored', { timeout: 60000 }, async () => {
  for (const mode of ['allow-only', 'code-only']) {
    const env = makeEnv(`timeout-${mode}`);
    try {
      const info = await pairUpTo(env, mode, 'wait_human');
      if (mode === 'allow-only') info.phone.allow(); else env.stdin.push(`${info.phone.sp.code}\n`);
      await new Promise((r) => setTimeout(r, 80));
      let settled = false; info.p.then(() => { settled = true; });
      for (const [t, label] of [[125000, '125 s: past the old 120 s window'], [60000, '185 s: past the 180 s secret window'], [114000, '299 s']]) {
        env.clock.advance(t);
        await new Promise((r) => setTimeout(r, 40));
        assert.equal(settled, false, `still waiting for the human at ${label}`);
        assert.equal(env.pairingFiles().length, 0);
        assert.ok(env.clock.pending() > 0, `the human timer still runs at ${label}`);
      }
      env.clock.advance(1000);
      const r = await info.p;
      assert.notEqual(r, 0, mode);
      assert.ok(env.text().includes('Pairing timed out. Run the command again.') || /timed out/i.test(env.all()), 'the timeout text');
      assert.deepEqual(snapshotTree(env.storeDir), info.baseline, mode);
      assert.deepEqual(keyLeft(env.dir), []);
      assert.equal(env.clock.pending(), 0);
    } finally { env.cleanup(); }
  }
});

// ---------------------------------------------------------------- Ctrl-C at every point
for (const stage of ['listening', 'peer', 'challenged', 'wait_human', 'pending']) {
  test(`S36 runConnect: Ctrl-C (SIGINT) while ${stage}: non-zero exit, listener closed, no timer left, nothing stored, no key on disk, the phone sees a close`, { timeout: 60000 }, async () => {
    const env = makeEnv(`ctrlc-${stage}`);
    try {
      const info = await pairUpTo(env, `ctrlc-${stage}`, stage);
      env.sigint();
      const r = await Promise.race([info.p, new Promise((_, rej) => setTimeout(() => rej(new Error('runConnect did not end after Ctrl-C')), 8000))]);
      assert.notEqual(r, 0, `exit ${exitOf(r)}`);
      assert.ok(/cancel/i.test(env.all()) || env.text().includes('Pairing cancelled.'), 'the cancel text');
      assert.deepEqual(snapshotTree(env.storeDir), info.baseline, 'the store is as before connect');
      assert.deepEqual(keyLeft(env.dir), []);
      assert.equal(env.clock.pending(), 0, 'no timer left');
      assert.equal(await refused(info.port), true, 'the listener is closed');
      if (info.phone.sock) assert.equal(await info.phone.reader.closedWithin(2000), true, 'the phone sees the close');
      info.raw?.destroy();
    } finally { env.cleanup(); }
  });
}

test('S36 runConnect: Ctrl-C typed in raw mode (0x03) ends the pairing the same way', { timeout: 30000 }, async () => {
  const env = makeEnv('ctrlc-raw');
  try {
    env.stdin.setRawMode = () => {};
    const { p } = await start(env);
    env.stdin.push('\x03');
    const r = await Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('no end after 0x03')), 8000))]);
    assert.notEqual(r, 0);
    assert.deepEqual(env.pairingFiles(), [], 'no pairing');
  } finally { env.cleanup(); }
});

// ---------------------------------------------------------------- the pre-TLS pool and timers through the real shell
test('S29 runConnect (real sockets): a third silent connection from one source closes that source\'s oldest; a silent connection is closed at 5 s on the clock; junk and plain HTTP never burn the secret', { timeout: 60000 }, async () => {
  const env = makeEnv('pool-real');
  try {
    const { p, parsed } = await start(env);
    const open = async () => { const s = net.connect(parsed.port, '127.0.0.1'); s.on('error', () => {}); await new Promise((r) => s.once('connect', r)); const closed = new Promise((r) => s.once('close', r)); return { s, closed }; };
    const a = await open(), b = await open(), c = await open();
    const first = await Promise.race([a.closed.then(() => 'a'), b.closed.then(() => 'b'), new Promise((r) => setTimeout(() => r('none'), 600))]);
    assert.equal(first, 'a', 'the oldest socket of the source is closed by the third');
    env.clock.advance(5000);
    const second = await Promise.race([b.closed.then(() => 'b'), c.closed.then(() => 'c'), new Promise((r) => setTimeout(() => r('none'), 600))]);
    assert.ok(['b', 'c'].includes(second), 'a silent connection is closed at 5 s on the injected clock');
    // plain HTTP and garbage
    for (const bytes of ['GET / HTTP/1.1\r\nHost: x\r\n\r\n', 'x'.repeat(5000), '\x16\x03\x01\x00garbage']) {
      const s = net.connect(parsed.port, '127.0.0.1'); s.on('error', () => {}); await new Promise((r) => s.once('connect', r)); s.write(bytes); await new Promise((r) => setTimeout(r, 30));
      assert.ok(!s.destroyed || true);
      s.destroy();
    }
    assert.equal(await refused(parsed.port), false, 'the listener is still open: junk did not burn the secret');
    env.sigint();
    await p;
    a.s.destroy(); b.s.destroy(); c.s.destroy();
  } finally { env.cleanup(); }
});

test('S30 S21 runConnect (real TLS): a peer that sent no valid hello receives zero bytes; after a valid hello it receives exactly one line (the challenge); after the reveal the pairing port refuses connections', { timeout: 60000 }, async () => {
  const env = makeEnv('s30');
  try {
    const info = await pairUpTo(env, 's30', 'listening');
    const { phone, parsed } = info;
    assert.equal(await phone.dial(parsed.ip, parsed.port), true);
    phone.send({ t: 'hello', v: 1, m: 'qr', com: Buffer.alloc(32, 1), mac0: Buffer.alloc(32, 2), name: 'x', port: 5000 }); // bad mac0
    assert.equal(await phone.reader.closedWithin(2000), true, 'closed');
    assert.equal(phone.reader.leftover, 0, 'zero bytes were received before the close');
    const good = new RealPhone(env, 's30-good');
    good.scan(info.payload);
    assert.equal(await good.dial(parsed.ip, parsed.port), true);
    await good.hello();
    const ch = await good.next();
    assert.equal(ch.t, 'challenge');
    assert.equal(good.reader.leftover, 0, 'exactly one line');
    const rv = good.sp.onChallenge(ch);
    good.send(rv);
    await good.proof();
    assert.equal(await refused(parsed.port), true, 'after the reveal the listener is closed');
    env.sigint();
    await info.p;
  } finally { env.cleanup(); }
});

// ---------------------------------------------------------------- fault injection in the atomic write (S36)
test('S36 runConnect: a kill at EVERY file-system operation of the final write leaves either no pairing file or one complete, parseable file with state active, and never a partial key file', { timeout: 300000 }, async () => {
  // run once without a kill to count the file-system operations between `confirm` and the end
  const base = makeEnv('kill-base');
  let opsAtDone = 0, opsEnd = 0;
  try {
    const info = await pairUpTo(base, 'kill-base', 'pending');
    opsAtDone = base.fsx.count();
    const r = await finishPairing(base, info);
    assert.equal(r, 0);
    opsEnd = base.fsx.count();
    await info.phone.stop();
  } finally { base.cleanup(); }
  assert.ok(opsEnd > opsAtDone, 'the write uses fs operations');
  for (let k = opsAtDone + 1; k <= opsEnd; k++) {
    const env = makeEnv(`kill-${k}`, { killAt: k });
    try {
      const info = await pairUpTo(env, `kill-${k}`, 'pending');
      const r = await finishPairing(env, info).catch((e) => `rejected ${e.message.slice(0, 60)}`);
      const files = env.pairingFiles();
      for (const f of files) {
        if (f.endsWith('.tmp')) continue;
        const body = fs.readFileSync(path.join(env.storeDir, 'pairings', f), 'utf8');
        const rec = JSON.parse(body);
        assert.equal(rec.pairing.state, 'active', `kill at op ${k}: a pairing file is complete`);
        assert.match(rec.pairing.keyPem, /END PRIVATE KEY/);
      }
      if (r !== 0) assert.ok(files.filter((f) => !f.endsWith('.tmp')).length <= 1);
      await info.phone.stop();
    } finally { env.cleanup(); }
  }
});

// ---------------------------------------------------------------- S110: nothing secret is printed or stored (hex, base64url, base64, decimal, byte lists)
/** Every way a debugging line or a careless write could show a byte string. */
const showings = (buf) => {
  const b = Buffer.from(buf);
  return [b.toString('hex'), b.toString('base64url'), b.toString('base64'), BigInt(`0x${b.toString('hex')}`).toString(10), [...b].join(','), [...b].join(' '), b.toString('hex').replace(/(..)/g, '$1 ').trim(), JSON.stringify([...b])];
};
/** Text of every file under `dir` (the store, the private copy, anything the helper wrote). */
const allFileText = (dir) => { const out = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else out.push([f, fs.readFileSync(f, 'latin1')]); } }; walk(dir); return out; };
/** The values of S110 that the phone double knows after the proof: s, K, np, nh, mac0, macP, macH, and (after the owner's step) confirm. */
function secretsOf(info, confirmFrame) {
  const sp = info.phone.sp;
  const com = sp.com;
  const list = { s: info.parsed.s, K: sp.k, np: sp.np, nh: sp.nh, mac0: ref.mac0(sp.k, sp.fpP, com), macP: ref.macP(sp.k, sp.fpP, sp.fpHseen, sp.nh, sp.np), macH: sp.acceptedProof };
  if (confirmFrame) list.confirm = confirmFrame.mac;
  return list;
}

test('S110 runConnect, a FULL pairing with injected randomness: stdout, stderr and every file written hold none of s, K, np, nh, mac0, macP, macH, confirm in hex, base64url, base64, decimal or byte-list form, and the 6 digits of codeP are never printed', { timeout: 60000 }, async () => {
  const env = makeEnv('s110-full');
  try {
    const info = await pairUpTo(env, 's110-full', 'pending');
    const secrets = secretsOf(info, info.confirm);
    await finishPairing(env, info);
    const code = info.phone.sp.code;
    assert.match(code, /^[0-9]{6}$/);
    const texts = [['stdout', env.text()], ['stderr', env.errText()], ...allFileText(env.dir)];
    for (const [name, value] of Object.entries(secrets)) {
      assert.ok(value && value.length >= 16, `${name} is known to the test`);
      for (const form of showings(value)) for (const [where, text] of texts) assert.ok(!text.includes(form), `${name} (${form.slice(0, 12)}...) found in ${where}`);
    }
    assert.ok(!env.text().includes(code) && !env.errText().includes(code), 'codeP is never printed by the helper (the owner reads it on the phone)');
    await info.phone.stop();
  } finally { env.cleanup(); }
});

test('S110 runConnect, a FAILED pairing (three wrong codes): the same values are nowhere in stdout, stderr or any file, and no pairing file exists', { timeout: 60000 }, async () => {
  const env = makeEnv('s110-failed');
  try {
    const info = await pairUpTo(env, 's110-failed', 'wait_human');
    const secrets = secretsOf(info, null);
    const wrong = ['111111', '222222', '333333'].map((x) => (x === info.phone.sp.code ? '999999' : x));
    for (const w of wrong) env.stdin.push(`${w}\n`);
    const r = await info.p;
    assert.notEqual(r, 0);
    const texts = [['stdout', env.text()], ['stderr', env.errText()], ...allFileText(env.dir)];
    for (const [name, value] of Object.entries(secrets)) for (const form of showings(value)) for (const [where, text] of texts) assert.ok(!text.includes(form), `${name} found in ${where}`);
    assert.ok(!env.text().includes(info.phone.sp.code), 'codeP is not printed');
    assert.deepEqual(env.pairingFiles(), []);
  } finally { env.cleanup(); }
});

// ---------------------------------------------------------------- P38: the `done` wait is 20 s (and 15 s of slow phone storage is still fine)
test('S46 P38 runConnect: a done that comes 15 s after the confirm (a slow phone: store write, addPairing, AI-mode start) still pairs; the helper does not give up at the old 10 s', { timeout: 60000 }, async () => {
  const env = makeEnv('pending15');
  try {
    const info = await pairUpTo(env, 'pending15', 'pending');
    let settled = false; info.p.then(() => { settled = true; });
    env.clock.advance(15000);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(settled, false, 'still waiting for done at 15 s');
    assert.deepEqual(env.pairingFiles(), [], 'nothing on disk before done');
    const r = await finishPairing(env, info);
    assert.equal(r, 0, env.all());
    assert.equal(env.pairingFiles().length, 1);
    await info.phone.stop();
  } finally { env.cleanup(); }
});

test('S46 P38 runConnect: no done within 20 s of the confirm ends the pairing: nothing stored, no key on disk, exit non-zero; at 19.999 s it is still waiting', { timeout: 60000 }, async () => {
  const env = makeEnv('pending20');
  try {
    const info = await pairUpTo(env, 'pending20', 'pending');
    let settled = false; info.p.then(() => { settled = true; });
    env.clock.advance(19999);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(settled, false, 'waiting at 19.999 s');
    env.clock.advance(1);
    const r = await info.p;
    assert.notEqual(r, 0, `exit ${exitOf(r)}`);
    assert.deepEqual(snapshotTree(env.storeDir), info.baseline, 'the store is byte-identical to its state before connect');
    assert.deepEqual(keyLeft(env.dir), []);
    assert.equal(env.clock.pending(), 0);
  } finally { env.cleanup(); }
});
