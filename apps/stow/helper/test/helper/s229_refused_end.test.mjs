// Group "helper": S229 (v2.0.1 lane B, B4): a refused connection ends the call in 5 s; only an address that does not answer waits for
// the request clock. Texts of lane T4 (S220, S221) are word for word as they were.
//
// Why it works.
// - The fake TLS world gives each address a script: `refuse` (ECONNREFUSED: the phone answers, nothing listens), `unreachable` and
//   `hang` (no answer at all: the blackhole of the harness). Elapsed time is the fake clock, read at the moment the call settles, so a
//   helper that waits for the request clock (30 s) or enters the retry schedule fails on the number, and one that ends too early
//   fails the contrast rows (no answer waits 30 s as before).
// - One test uses a REAL closed port (bound, then closed) with the real clock and real sockets and measures wall time, so the fake
//   `refuse` is not the only evidence that a real ECONNREFUSED is the one that counts.
// - The end-to-end rows run the real `run` with the fake world: the exact text of a tools call and of stow_status is compared.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dialPhone, DialError } from '../../src/dial.mjs';
import { main } from '../../src/cli.mjs';
import { StowError } from '../../src/errors.mjs';
import { TEXTS } from '../../src/texts.mjs';
import { FakeClock } from './support/clock.mjs';
import { FakeTls, fakeServerCert, scriptedPhone } from './support/sockets.mjs';
import { makeDeps, plantPairing, LINUX_STORE_ROOT, FakeStore } from './support/misc.mjs';
import { makeRecord } from './support/util.mjs';

const W = (id) => TEXTS[id].wording.replaceAll('{package}', 'stow-mcp@0.1.0');
const SRV = fakeServerCert('phone');
const REC = makeRecord('s229', { phoneCertPem: SRV.certPem, fpPBytes: SRV.pin, host: '192.168.1.23', port: 41234 });
const dialCode = (c) => (e) => e instanceof DialError && e instanceof StowError && e.code === c;
const server = (o = {}) => ({ type: 'server', after: 0, certPem: SRV.certPem, certDer: SRV.certDer, ...o });
const isStored = (h) => h === REC.host;

function track(p, clock) {
  const s = { settled: false, value: undefined, error: undefined, at: undefined };
  s.p = p.then((v) => { s.settled = true; s.value = v; s.at = clock.now(); }, (e) => { s.settled = true; s.error = e; s.at = clock.now(); });
  return s;
}
function dialWorld(behavior) {
  const clock = new FakeClock();
  const t = new FakeTls({ clock, behavior });
  const { deps } = makeDeps({ clock, tls: t });
  const t0 = clock.now();
  const notices = [];
  const call = () => track(dialPhone(deps, { pairing: structuredClone(REC), store: new FakeStore([REC]), helperVersion: '0.1.0', clientLabel: 'claude-code', onNotice: (id) => notices.push({ id, at: clock.now() - t0 }) }), clock);
  return { clock, tls: t, t0, call, notices };
}
const attemptTimes = (w, host) => w.tls.attemptsTo(host).map((a) => a.at - w.t0);

// ---------------------------------------------------------------- the stored address refuses

test('S229 (a) a refused stored address and a /24 where nobody listens: the call fails with dial_refused at once (inside 5 s), the stored address is dialed ONCE, no retry after 1 s', async () => {
  const w = dialWorld(() => ({ type: 'refuse' }));
  const s = w.call();
  await w.clock.run(5000);
  assert.ok(s.settled, 'ended by 5 s');
  assert.ok(dialCode('dial_refused')(s.error), String(s.error?.code));
  assert.ok(s.at - w.t0 <= 5000);
  assert.deepEqual(attemptTimes(w, REC.host), [0], 'no retry of the stored address after a refusal');
  assert.deepEqual(w.notices.map((n) => n.id), ['run.searching', 'run.not_found'], 'the search ran and said it found nothing');
  await w.clock.run(60000);
  assert.deepEqual(attemptTimes(w, REC.host), [0], 'nothing is dialed later either');
});

test('S229 (a) the one search of the /24 still runs after a refusal (S61): 253 candidates, once', async () => {
  const w = dialWorld((host) => (isStored(host) ? { type: 'refuse' } : { type: 'refuse', after: 50 }));
  const s = w.call();
  await w.clock.run(5000);
  assert.ok(dialCode('dial_refused')(s.error));
  assert.equal(w.tls.attempts.filter((a) => !isStored(a.host)).length, 253);
});

test('S229 (a) a phone that moved is still found after a refusal: the link is made and the address stored', async () => {
  const NEW = '192.168.1.200';
  const w = dialWorld((host) => (host === NEW ? server({ after: 300, phone: scriptedPhone({}) }) : { type: 'refuse' }));
  const s = w.call();
  await w.clock.run(1000);
  assert.ok(s.value, 'link');
  assert.equal(s.value.address.host, NEW);
});

test('S229 (a) the search that would take 8 s (nobody answers on the /24) is stopped: the call ends at exactly 5000 ms after the refusal with dial_refused, and every candidate dial is abandoned', async () => {
  const w = dialWorld((host) => (isStored(host) ? { type: 'refuse' } : { type: 'hang' }));
  const s = w.call();
  await w.clock.run(4999);
  assert.equal(s.settled, false, 'not before 5 s: the search gets its time');
  await w.clock.run(1);
  assert.ok(s.settled);
  assert.ok(dialCode('dial_refused')(s.error));
  assert.equal(s.at - w.t0, 5000);
  for (const a of w.tls.attempts) if (a.socket.outcome === null) assert.equal(a.socket.destroyed, true, `${a.host} abandoned`);
  assert.deepEqual(w.notices.map((n) => n.id), ['run.searching', 'run.not_found'], 'the person is told that the search found nothing, also when the 5 s ended it');
  assert.equal(w.notices.at(-1).at, 5000);
});

test('S229 (a) the 5 s run from the refusal, not from the call: a refusal that comes at 700 ms ends the call at 5700 ms', async () => {
  const w = dialWorld((host) => (isStored(host) ? { type: 'refuse', after: 700 } : { type: 'hang' }));
  const s = w.call();
  await w.clock.run(5699);
  assert.equal(s.settled, false);
  await w.clock.run(1);
  assert.ok(dialCode('dial_refused')(s.error));
  assert.equal(s.at - w.t0, 5700);
});

// ---------------------------------------------------------------- an address that does not answer waits as before

for (const [name, stored] of [['hangs (no answer at all)', { type: 'hang' }], ['has no route (EHOSTUNREACH)', { type: 'unreachable' }]]) {
  test(`S229 (b) a stored address that ${name} does NOT end at 5 s: the call runs to the request clock and fails with dial_timeout at 30 s`, async () => {
    const w = dialWorld((host) => (isStored(host) ? stored : { type: 'refuse' }));
    const s = w.call();
    await w.clock.run(29999);
    assert.equal(s.settled, false, 'the request clock is the limit');
    await w.clock.run(1);
    assert.ok(dialCode('dial_timeout')(s.error));
    assert.equal(s.at - w.t0, 30000);
    assert.ok(attemptTimes(w, REC.host).length >= 3, 'the retry schedule ran');
  });
}

test('S229 (b) a refusal after earlier retries ends the call at once: no answer first, a refusal at the retry after 1 s, then dial_refused and no third dial', async () => {
  const w = dialWorld((host, port, index) => (isStored(host) ? (index === 0 ? { type: 'unreachable' } : { type: 'refuse' }) : { type: 'refuse' }));
  const s = w.call();
  await w.clock.run(6000);
  assert.ok(dialCode('dial_refused')(s.error), String(s.error?.code));
  assert.ok(s.at - w.t0 <= 6000, 'at the latest 5 s after the refusal');
  assert.deepEqual(attemptTimes(w, REC.host), [0, 1000], 'the schedule would have dialed again at 3000');
});

test('S229 (c) a pin failure is final at once, as before', async () => {
  const ROGUE = fakeServerCert('rogue');
  const w = dialWorld((host) => (isStored(host) ? server({ after: 100, certPem: ROGUE.certPem, certDer: ROGUE.certDer }) : { type: 'refuse' }));
  const s = w.call();
  await w.clock.run(1000);
  assert.ok(dialCode('dial_pin')(s.error));
  assert.ok(s.at - w.t0 <= 1000);
});

test('S229 (d) the next request after a refused call dials again at once', async () => {
  const w = dialWorld((host) => (isStored(host) ? { type: 'refuse' } : { type: 'refuse' }));
  const a = w.call();
  await w.clock.run(5000);
  assert.ok(dialCode('dial_refused')(a.error));
  const before = w.tls.attemptsTo(REC.host).length;
  const b = w.call();
  await w.clock.run(1);
  assert.equal(w.tls.attemptsTo(REC.host).length, before + 1);
  assert.ok(b);
});

// ---------------------------------------------------------------- a real closed port, real sockets, real clock

const run = promisify(execFile);
test('S229 a REAL closed port (bound, then closed) with real sockets and the real clock: dial_refused, wall time under 5 s', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'stow-s229-'));
  try {
    const key = path.join(tmp, 'k.pem'); const crt = path.join(tmp, 'c.pem');
    await run('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-subj', '/CN=s229', '-days', '3', '-keyout', key, '-out', crt, '-addext', 'extendedKeyUsage=serverAuth,clientAuth']);
    const certPem = await fsp.readFile(crt, 'utf8'); const keyPem = await fsp.readFile(key, 'utf8');
    const srv = net.createServer();
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const { port } = srv.address();
    await new Promise((r) => srv.close(r));
    const realClock = { now: () => Date.now(), setTimer: (ms, cb) => { const t = setTimeout(cb, ms); return { cancel: () => clearTimeout(t) }; } };
    const pairing = structuredClone({ ...REC, host: '127.0.0.1', port, certPem, keyPem, phoneCertPem: certPem });
    const t0 = Date.now();
    await assert.rejects(
      dialPhone({ tls, clock: realClock, env: process.env }, { pairing, store: new FakeStore([pairing]), helperVersion: '0.1.0', clientLabel: 'x', onNotice: () => {} }),
      dialCode('dial_refused'),
    );
    const ms = Date.now() - t0;
    assert.ok(ms < 5500, `a refused port ended the call in ${ms} ms`);
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- the real `run`: the exact texts of S221, in 5 s

const send = (w, obj) => w.deps.stdin.push(`${JSON.stringify(obj)}\n`);
const INIT = { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: { sampling: {} }, clientInfo: { name: 'claude-code', version: '2.1.0' } } };

function runWorld(behavior) {
  const clock = new FakeClock();
  const t = new FakeTls({ clock, behavior });
  const w = makeDeps({ clock, tls: t });
  plantPairing(w.fs, REC, { root: LINUX_STORE_ROOT });
  return { ...w, clock, tls: t };
}

test('S229 + S221 the real run: a tools call and stow_status after a refusal get the exact texts of the table inside 5 s (rows 1 to 6 of a force-stopped phone)', async () => {
  const w = runWorld({ type: 'refuse' });
  const done = main(['run'], w.deps);
  send(w, INIT);
  send(w, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'stat', arguments: { path: '/x' } } });
  send(w, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'stow_status', arguments: {} } });
  await w.clock.run(5000);
  const out = w.stdout.json();
  const call = out.find((m) => m.id === 1);
  const status = out.find((m) => m.id === 2);
  assert.ok(call, 'the tools call is answered inside 5 s');
  assert.deepEqual(call, { jsonrpc: '2.0', id: 1, error: { code: -32000, message: W('ai.phone_unreachable') } });
  assert.ok(status, 'stow_status is answered inside 5 s');
  assert.equal(status.result.content[0].text, W('ai.status_causes'));
  assert.equal(w.tls.attemptsTo(REC.host).length, 1, 'the stored address was dialed once: a refusal is not retried');
  w.deps.stdin.end(); await w.clock.run(31000); await done;
});

test('S229 + S221 the real run: an address that does not answer still ends at the request clock (30 s), not at 5 s, with the same texts', async () => {
  const w = runWorld((host) => (isStored(host) ? { type: 'hang' } : { type: 'refuse' }));
  const done = main(['run'], w.deps);
  send(w, INIT);
  send(w, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'stat', arguments: { path: '/x' } } });
  await w.clock.run(5000);
  assert.equal(w.stdout.json().find((m) => m.id === 1), undefined, 'no answer at 5 s');
  await w.clock.run(25000);
  assert.deepEqual(w.stdout.json().find((m) => m.id === 1), { jsonrpc: '2.0', id: 1, error: { code: -32000, message: W('ai.phone_unreachable') } });
  w.deps.stdin.end(); await w.clock.run(31000); await done;
});
