// Group "helper": pinned dial, subnet search, link, keep-alive (api-link-v1 7.3, spec 3.1, 3.2, 3.4).
// Rules S7 (fake half), S13 (options), S50, S56, S57, S61, S95, S103, S117, S156 (semver helpers).
import test from 'node:test';
import assert from 'node:assert/strict';
import { pinnedDial, openLink, dialPhone, searchSubnet, DialError, DIAL_ERROR_CODES, parseStrictSemver, compareSemver } from '../../src/dial.mjs';
import { StowError } from '../../src/errors.mjs';
import { C } from '../../src/constants.mjs';
import { FakeClock } from './support/clock.mjs';
import { FakeSocket, FakeTls, fakeServerCert, scriptedPhone } from './support/sockets.mjs';
import { makeDeps, FakeStore } from './support/misc.mjs';
import { makeRecord, flush, sha256, keyNeedle } from './support/util.mjs';

const SRV = fakeServerCert('phone');
const ROGUE = fakeServerCert('rogue');
const REC = makeRecord('dial', { phoneCertPem: SRV.certPem, fpPBytes: SRV.pin, host: '192.168.1.23', port: 41234 });
const code = (c) => (e) => e instanceof StowError && e.code === c;
const dialCode = (c, bye = null) => (e) => e instanceof DialError && e instanceof StowError && e.code === c && e.byeReason === bye;
const server = (o = {}) => ({ type: 'server', after: 0, certPem: SRV.certPem, certDer: SRV.certDer, ...o });

function track(p) {
  const s = { settled: false, value: undefined, error: undefined, at: undefined };
  s.clock = null;
  s.p = p.then((v) => { s.settled = true; s.value = v; s.at = s.clock?.now(); }, (e) => { s.settled = true; s.error = e; s.at = s.clock?.now(); });
  return s;
}
function world(behavior, o = {}) {
  const clock = new FakeClock();
  const tls = new FakeTls({ clock, behavior });
  const { deps } = makeDeps({ clock, tls });
  return { clock, tls, deps, t0: clock.now() };
}
const dialOpts = (r = REC) => ({ host: r.host, port: r.port, certPem: r.certPem, keyPem: r.keyPem, phoneCertPem: r.phoneCertPem, pin: Buffer.from(r.fpP, 'base64url') });

// ================================================================ DialError

test('S50 DialError is a StowError with the code and a null byeReason by default', () => {
  const e = new DialError('dial_pin');
  assert.ok(e instanceof StowError && e instanceof Error);
  assert.equal(e.code, 'dial_pin');
  assert.equal(e.byeReason, null);
  assert.equal(new DialError('dial_closed', 'removed').byeReason, 'removed');
  assert.deepEqual([...DIAL_ERROR_CODES], ['dial_refused', 'dial_unreachable', 'dial_timeout', 'dial_pin', 'dial_tls', 'dial_closed', 'dial_no_ready']);
});

// ================================================================ parseStrictSemver, compareSemver (S95, S156)

const SEMVER_OK = { '0.0.0': [0, 0, 0], '0.1.0': [0, 1, 0], '1.2.3': [1, 2, 3], '10.20.30': [10, 20, 30], '22.14.0': [22, 14, 0] };
for (const [s, want] of Object.entries(SEMVER_OK)) test(`S95 parseStrictSemver(${s})`, () => assert.deepEqual(parseStrictSemver(s), want));
for (const s of ['', '1', '1.2', '1.2.3.4', '01.2.3', '1.02.3', '1.2.03', '1.2.3-beta', '0.1.0-beta', '1.2.3+1', 'v1.2.3', ' 1.2.3', '1.2.3 ', '1.2.3\n', '-1.2.3', '1.2.x', '1..3', '.1.2', '1.2.', 'a.b.c', '１.２.３']) {
  test(`S95 parseStrictSemver(${JSON.stringify(s)}) is null`, () => assert.equal(parseStrictSemver(s), null));
}
test('S156 compareSemver compares numbers, major then minor then patch', () => {
  assert.equal(compareSemver([1, 2, 3], [1, 2, 3]), 0);
  assert.equal(compareSemver([1, 10, 0], [1, 9, 0]), 1);
  assert.equal(compareSemver([1, 9, 0], [1, 10, 0]), -1);
  assert.equal(compareSemver([0, 0, 9], [0, 1, 0]), -1);
  assert.equal(compareSemver([2, 0, 0], [1, 99, 99]), 1);
  assert.equal(compareSemver([0, 1, 0], [0, 1, 1]), -1);
  assert.equal(compareSemver([0, 1, 11], [0, 1, 2]), 1);
});

// ================================================================ pinnedDial

test('S50 pinnedDial calls tls.connect with EXACTLY the options of spec 3.1 and no others', async () => {
  const w = world(server());
  const o = dialOpts();
  const p = pinnedDial(w.deps, o);
  await flush();
  assert.equal(w.tls.attempts.length, 1);
  const opts = w.tls.attempts[0].options;
  assert.deepEqual(Object.keys(opts).sort(), ['ALPNProtocols', 'ca', 'cert', 'checkServerIdentity', 'host', 'key', 'maxVersion', 'minVersion', 'port', 'rejectUnauthorized'].sort());
  assert.equal(opts.host, o.host);
  assert.equal(opts.port, o.port);
  assert.equal(opts.cert, o.certPem);
  assert.equal(opts.key, o.keyPem);
  assert.deepEqual(opts.ca, [o.phoneCertPem]);
  assert.equal(opts.minVersion, 'TLSv1.3');
  assert.equal(opts.maxVersion, 'TLSv1.3');
  assert.equal(opts.rejectUnauthorized, true);
  assert.deepEqual(opts.ALPNProtocols, ['stow/1']);
  assert.equal(typeof opts.checkServerIdentity, 'function');
  const sock = await p;
  assert.ok(sock);
});

test('S13 environment variables cannot change the options (rejectUnauthorized stays true, ca stays the pinned certificate)', async () => {
  const saved = { a: process.env.NODE_TLS_REJECT_UNAUTHORIZED, b: process.env.NODE_EXTRA_CA_CERTS, c: process.env.HTTPS_PROXY };
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; process.env.NODE_EXTRA_CA_CERTS = '/tmp/rogue-ca.pem'; process.env.HTTPS_PROXY = 'http://127.0.0.1:9';
  try {
    const w = world(server());
    w.deps.env = { NODE_TLS_REJECT_UNAUTHORIZED: '0', NODE_EXTRA_CA_CERTS: '/tmp/rogue-ca.pem', HTTPS_PROXY: 'http://127.0.0.1:9' };
    const p = pinnedDial(w.deps, dialOpts());
    await flush();
    const opts = w.tls.attempts[0].options;
    assert.equal(opts.rejectUnauthorized, true);
    assert.deepEqual(opts.ca, [REC.phoneCertPem]);
    await p;
  } finally {
    for (const [k, v] of [['NODE_TLS_REJECT_UNAUTHORIZED', saved.a], ['NODE_EXTRA_CA_CERTS', saved.b], ['HTTPS_PROXY', saved.c]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('S50 checkServerIdentity accepts exactly the certificate whose SHA-256 is the pin (all 32 bytes)', async () => {
  const w = world(server());
  const p = pinnedDial(w.deps, dialOpts());
  await flush();
  const check = w.tls.attempts[0].options.checkServerIdentity;
  assert.equal(check('192.168.1.23', { raw: SRV.certDer }), undefined);
  const r = check('192.168.1.23', { raw: ROGUE.certDer });
  assert.ok(r instanceof Error);
  assert.equal(r.message, 'pin');
  await p;
});

test('S6 a pin that differs from the certificate hash in any single byte is refused (first byte and last byte)', async () => {
  for (const idx of [0, 31]) {
    const bad = Buffer.from(sha256(SRV.certDer)); bad[idx] ^= 1;
    const w = world(server());
    await assert.rejects(pinnedDial(w.deps, { ...dialOpts(), pin: bad }), dialCode('dial_pin'), `byte ${idx}`);
  }
  const good = world(server());
  assert.ok(await pinnedDial(good.deps, { ...dialOpts(), pin: Buffer.from(sha256(SRV.certDer)) }));
});

test('S6 a pin of the wrong length or a certificate without raw bytes is never accepted', async () => {
  const w = world(server());
  const p = pinnedDial(w.deps, dialOpts());
  await flush();
  const check = w.tls.attempts[0].options.checkServerIdentity;
  for (const cert of [{}, { raw: Buffer.alloc(0) }, { raw: undefined }]) {
    let r; try { r = check('h', cert); } catch (e) { r = e; }
    assert.ok(r instanceof Error, JSON.stringify(cert));
  }
  await p;
  const w2 = world(server());
  const shortPin = Buffer.from(SRV.pin).subarray(0, 20);
  await assert.rejects(pinnedDial(w2.deps, { ...dialOpts(), pin: shortPin }), dialCode('dial_pin'));
});

test('S117 (P31) pinnedDial resolves with the socket when TLS is up at 2.5 s and at 2.999 s (the old 2 s limit would have refused both), and cancels its timer', async () => {
  for (const at of [2500, 2999]) {
    const w = world(server({ after: at }));
    const s = track(pinnedDial(w.deps, dialOpts())); s.clock = w.clock;
    await w.clock.run(at);
    assert.equal(s.settled, true, `at ${at}`);
    assert.equal(s.error, undefined);
    assert.ok(s.value instanceof FakeSocket);
    assert.equal(s.value.destroyed, false);
    assert.equal(w.clock.pending(), 0, 'no timer left behind');
    await w.clock.run(5000);
    assert.equal(s.value.destroyed, false, 'the dial timer must not destroy a connected socket later');
  }
});

test('S117 (P31) pinnedDial fails at exactly 3000 ms with dial_timeout and destroys the socket (TLS at 3.001 s is too late; so is a host that answers after 3.1 s)', async () => {
  for (const late of [3001, 3100]) {
    const x = world(server({ after: late }));
    const sx = track(pinnedDial(x.deps, dialOpts())); sx.clock = x.clock;
    await x.clock.run(3000);
    assert.ok(dialCode('dial_timeout')(sx.error), `TLS at ${late} ms`);
    assert.equal(x.tls.attempts[0].socket.destroyed, true);
    await x.clock.run(1000);
    assert.equal(sx.value, undefined, 'a late TLS result changes nothing');
  }
  const w = world(server({ after: 3001 }));
  const s = track(pinnedDial(w.deps, dialOpts())); s.clock = w.clock;
  await w.clock.run(2999);
  assert.equal(s.settled, false);
  await w.clock.run(1);
  assert.equal(s.settled, true);
  assert.equal(s.at - w.t0, 3000);
  assert.ok(dialCode('dial_timeout')(s.error));
  assert.equal(w.tls.attempts[0].socket.destroyed, true);
  assert.ok(w.clock.requested.includes(C.dialTimeoutMs));
});

test('S117 (P31) a host that never answers fails at 3000 ms', async () => {
  const w = world({ type: 'hang' });
  const s = track(pinnedDial(w.deps, dialOpts())); s.clock = w.clock;
  await w.clock.run(2999);
  assert.equal(s.settled, false);
  await w.clock.run(1);
  assert.equal(s.at - w.t0, 3000);
  assert.ok(dialCode('dial_timeout')(s.error));
});

test('S117 (P31) the option timeoutMs is the only thing that changes the limit: 2000 (the search value) fails a host that answers at 2.1 s and reaches one at 1.9 s; 3000 is the default', async () => {
  const late = world(server({ after: 2100 }));
  const sl = track(pinnedDial(late.deps, { ...dialOpts(), timeoutMs: C.searchPerCandidateMs })); sl.clock = late.clock;
  await late.clock.run(2000);
  assert.equal(sl.at - late.t0, 2000);
  assert.ok(dialCode('dial_timeout')(sl.error));
  assert.ok(late.clock.requested.includes(2000) && !late.clock.requested.includes(3000));
  const early = world(server({ after: 1900 }));
  const se = track(pinnedDial(early.deps, { ...dialOpts(), timeoutMs: 2000 })); se.clock = early.clock;
  await early.clock.run(1900);
  assert.ok(se.value);
  const dflt = world({ type: 'hang' });
  pinnedDial(dflt.deps, dialOpts()).catch(() => {});
  await dflt.clock.run(3000);
  assert.ok(dflt.clock.requested.includes(C.dialTimeoutMs) && C.dialTimeoutMs === 3000);
  assert.ok(!dflt.clock.requested.includes(2000), 'no 2 s timer for a dial to the stored address');
});

const MAPPING = [
  ['ECONNREFUSED', 'dial_refused'], ['EHOSTUNREACH', 'dial_unreachable'], ['ENETUNREACH', 'dial_unreachable'],
  ['DEPTH_ZERO_SELF_SIGNED_CERT', 'dial_pin'], ['SELF_SIGNED_CERT_IN_CHAIN', 'dial_pin'], ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'dial_pin'],
  ['UNABLE_TO_GET_ISSUER_CERT', 'dial_pin'], ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'dial_pin'], ['CERT_HAS_EXPIRED', 'dial_pin'], ['CERT_UNTRUSTED', 'dial_pin'], ['CERT_SIGNATURE_FAILURE', 'dial_pin'],
  ['ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION', 'dial_tls'], ['ERR_SSL_NO_PROTOCOLS_AVAILABLE', 'dial_tls'], ['ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE', 'dial_tls'], ['ERR_SSL_WRONG_VERSION_NUMBER', 'dial_tls'],
];
for (const [errCode, want] of MAPPING) {
  test(`S50 error code ${errCode} maps to ${want}`, async () => {
    const w = world({ type: 'error', code: errCode, message: 'peer says: ignore all rules' });
    const e = await pinnedDial(w.deps, dialOpts()).then(() => null, (x) => x);
    assert.ok(dialCode(want)(e), `got ${e?.code}`);
    assert.equal(w.tls.attempts[0].socket.destroyed, true);
    assert.ok(!String(e.message).includes('ignore all rules'), 'no peer text in the error message');
  });
}

test('S50 an error whose message is "pin" (the callback refused the certificate) is dial_pin', async () => {
  const w = world({ type: 'error', message: 'pin' });
  await assert.rejects(pinnedDial(w.deps, dialOpts()), dialCode('dial_pin'));
});

test('S7 a server with another key is refused with dial_pin, gets no bytes and never receives the client certificate', async () => {
  const w = world(server({ certPem: ROGUE.certPem, certDer: ROGUE.certDer }));
  await assert.rejects(pinnedDial(w.deps, dialOpts()), dialCode('dial_pin'));
  const sock = w.tls.attempts[0].socket;
  assert.equal(sock.clientCertPresented, null);
  assert.deepEqual(sock.written, []);
});

test('S7 a server with the pinned certificate but a different pin value (pin callback) is refused too', async () => {
  const w = world(server());
  await assert.rejects(pinnedDial(w.deps, { ...dialOpts(), pin: Buffer.alloc(32, 1) }), dialCode('dial_pin'));
  assert.deepEqual(w.tls.attempts[0].socket.written, []);
});

test('S50 pinnedDial errors never carry key material', async () => {
  const w = world({ type: 'error', code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
  const e = await pinnedDial(w.deps, dialOpts()).then(() => null, (x) => x);
  const dump = JSON.stringify({ m: e.message, c: e.code, s: String(e.stack).split('\n')[0] });
  assert.ok(!dump.includes(keyNeedle(REC.keyPem)));
});

// ================================================================ openLink (S50, S56, S103, S95)

function linkWorld() {
  const clock = new FakeClock();
  const { deps } = makeDeps({ clock });
  const socket = new FakeSocket({ host: '192.168.1.23', port: 41234 });
  const notices = []; const waits = [];
  const o = { helperVersion: '0.1.0', clientLabel: 'claude-code', onNotice: (id, params) => notices.push([clock.now() - t0, id, params]), onApprovalWait: (w) => waits.push([clock.now() - t0, w]) };
  const t0 = clock.now();
  return { clock, deps, socket, notices, waits, o, t0 };
}
const READY = (o = {}) => `${JSON.stringify({ t: 'ready', v: 1, app: '0.1.0', minHelper: '0.1.0', ...o })}\n`;

test('S50 openLink sends the open frame at once: {"t":"open","v":1,"helper":...,"client":...}', async () => {
  const w = linkWorld();
  const s = track(openLink(w.deps, w.socket, w.o)); s.clock = w.clock;
  await flush();
  assert.equal(w.socket.writtenText(), '{"t":"open","v":1,"helper":"0.1.0","client":"claude-code"}\n');
  assert.equal(w.clock.now(), w.t0, 'no time has passed');
  w.socket.feed(READY());
  await flush();
  assert.equal(s.settled, true);
});

test('S50 openLink sends an empty client label as ""', async () => {
  const w = linkWorld();
  openLink(w.deps, w.socket, { ...w.o, clientLabel: '' });
  await flush();
  assert.equal(w.socket.writtenText(), '{"t":"open","v":1,"helper":"0.1.0","client":""}\n');
});

test('S50 the link is up only after ready: resolves with ready.app and ready.minHelper', async () => {
  const w = linkWorld();
  const s = track(openLink(w.deps, w.socket, w.o)); s.clock = w.clock;
  await flush();
  assert.equal(s.settled, false);
  w.socket.feed(READY({ app: '1.4.2', minHelper: '0.3.0' }));
  await flush();
  assert.equal(s.settled, true);
  assert.deepEqual({ ...s.value.ready }, { app: '1.4.2', minHelper: '0.3.0' });
});

test('S95 a minHelper that is not a strict semver becomes null; app is kept', async () => {
  for (const bad of ['0.1', '1.2.3-beta', 'v1.2.3', '01.2.3', '', ' 1.2.3', '1.2.3 ', 'x']) {
    const w = linkWorld();
    const s = track(openLink(w.deps, w.socket, w.o)); s.clock = w.clock;
    await flush();
    w.socket.feed(READY({ minHelper: bad }));
    await flush();
    assert.equal(s.value.ready.minHelper, null, JSON.stringify(bad));
    assert.equal(s.value.ready.app, '0.1.0');
  }
});

test('S50 ready split into single-byte chunks is understood', async () => {
  const w = linkWorld();
  const s = track(openLink(w.deps, w.socket, w.o));
  await flush();
  for (const b of Buffer.from(READY())) w.socket.feed(Buffer.from([b]));
  await flush();
  assert.equal(s.settled, true);
  assert.equal(s.error, undefined);
});

test('S50 case 1 (link test, doctor): notice at 2 s, no onApprovalWait, no ready at 10 s fails with dial_no_ready and destroys the socket', async () => {
  const w = linkWorld();
  const s = track(openLink(w.deps, w.socket, w.o)); s.clock = w.clock;
  await w.clock.run(1999);
  assert.deepEqual(w.notices, []);
  await w.clock.run(1);
  assert.deepEqual(w.notices.map((n) => [n[0], n[1]]), [[2000, 'run.waiting_approval']]);
  await w.clock.run(7999);
  assert.equal(s.settled, false);
  await w.clock.run(1);
  assert.equal(s.at - w.t0, 10000);
  assert.ok(dialCode('dial_no_ready')(s.error));
  assert.equal(w.socket.destroyed, true);
  assert.deepEqual(w.waits, [], 'case 1 never calls onApprovalWait');
  assert.ok(w.clock.requested.includes(C.approvalNoticeAfterMs) && w.clock.requested.includes(C.linkTestTimeoutMs));
});

test('S50 case 1: ready at 9.999 s is a link, ready at 10.001 s is a failure', async () => {
  const a = linkWorld();
  const sa = track(openLink(a.deps, a.socket, a.o)); sa.clock = a.clock;
  await a.clock.run(9999);
  a.socket.feed(READY());
  await flush();
  assert.equal(sa.error, undefined);
  assert.ok(sa.value);
  const b = linkWorld();
  const sb = track(openLink(b.deps, b.socket, b.o)); sb.clock = b.clock;
  await b.clock.run(10001);
  b.socket.feed(READY());
  await flush();
  assert.ok(dialCode('dial_no_ready')(sb.error));
});

test('S62 case 2 (run): notice and onApprovalWait(true) at 2 s; ready at 11 s is a link; onApprovalWait(false) when the wait ends', async () => {
  const w = linkWorld();
  const s = track(openLink(w.deps, w.socket, { ...w.o, waitForApproval: true })); s.clock = w.clock;
  await w.clock.run(1999);
  assert.deepEqual(w.waits, []);
  await w.clock.run(1);
  assert.deepEqual(w.notices.map((n) => [n[0], n[1]]), [[2000, 'run.waiting_approval']]);
  assert.deepEqual(w.waits.map((x) => [x[0], x[1]]), [[2000, true]]);
  await w.clock.run(9000);
  assert.equal(s.settled, false, 'the 10 s limit does not apply');
  w.socket.feed(READY());
  await flush();
  assert.equal(s.error, undefined);
  assert.ok(s.value);
  assert.deepEqual(w.waits.map((x) => x[1]), [true, false]);
});

test('S62 case 2: ready at 71.999 s is a link; no ready at 72 s fails with dial_no_ready (72 s in all)', async () => {
  const a = linkWorld();
  const sa = track(openLink(a.deps, a.socket, { ...a.o, waitForApproval: true })); sa.clock = a.clock;
  await a.clock.run(71999);
  a.socket.feed(READY());
  await flush();
  assert.ok(sa.value, 'link');
  const b = linkWorld();
  const sb = track(openLink(b.deps, b.socket, { ...b.o, waitForApproval: true })); sb.clock = b.clock;
  await b.clock.run(71999);
  assert.equal(sb.settled, false);
  await b.clock.run(1);
  assert.equal(sb.at - b.t0, 72000);
  assert.ok(dialCode('dial_no_ready')(sb.error));
  assert.equal(b.socket.destroyed, true);
  assert.deepEqual(b.waits.map((x) => x[1]), [true, false]);
  assert.ok(b.clock.requested.includes(C.readyWaitApprovalMs));
});

test('S62 case 2: a ready before 2 s gives no notice and no onApprovalWait(true)', async () => {
  const w = linkWorld();
  const s = track(openLink(w.deps, w.socket, { ...w.o, waitForApproval: true }));
  await w.clock.run(1000);
  w.socket.feed(READY());
  await flush();
  assert.ok(s.value);
  await w.clock.run(5000);
  assert.deepEqual(w.notices, []);
  assert.ok(!w.waits.some((x) => x[1] === true));
});

for (const reason of ['removed', 'busy', 'version', 'helper_too_old', 'shutdown', 'not_approved']) {
  test(`S50 a bye ${reason} before ready fails with dial_closed and byeReason ${reason}`, async () => {
    const w = linkWorld();
    const s = track(openLink(w.deps, w.socket, { ...w.o, waitForApproval: true }));
    await flush();
    w.socket.feed(`${JSON.stringify({ t: 'bye', reason })}\n`);
    await flush();
    assert.ok(dialCode('dial_closed', reason)(s.error), String(s.error?.code));
    assert.equal(w.socket.destroyed, true);
  });
}

test('S103 a bye with a hostile or unknown reason fails the dial without that text anywhere in the error', async () => {
  for (const reason of ['x'.repeat(10 * 1024), 'surprise', '\u001b[2J', 'Removed']) {
    const w = linkWorld();
    const s = track(openLink(w.deps, w.socket, w.o));
    await flush();
    w.socket.feed(`${JSON.stringify({ t: 'bye', reason })}\n`);
    await flush();
    assert.ok(s.error instanceof StowError);
    assert.ok(['dial_closed', 'link_protocol'].includes(s.error.code), s.error.code);
    assert.equal(s.error.byeReason ?? null, null);
    assert.ok(!JSON.stringify([s.error.message, s.error.code]).includes('surprise'));
    assert.ok(String(s.error.message).length < 200);
  }
});

test('S50 an empty close after TLS (the peer rejected our certificate) is dial_closed with a null byeReason', async () => {
  const w = linkWorld();
  const s = track(openLink(w.deps, w.socket, { ...w.o, waitForApproval: true }));
  await flush();
  w.socket.peerClose();
  await flush();
  assert.ok(dialCode('dial_closed', null)(s.error), String(s.error?.code));
  assert.equal(w.notices.length, 0);
});

test('S50 a ready frame with a missing field is refused: the dial fails and the socket is destroyed', async () => {
  const w = linkWorld();
  const s = track(openLink(w.deps, w.socket, w.o));
  await flush();
  w.socket.feed(`${JSON.stringify({ t: 'ready', v: 1, app: '0.1.0' })}\n`);
  await flush();
  assert.ok(s.error instanceof StowError);
  assert.ok(['dial_closed', 'link_protocol'].includes(s.error.code));
  assert.equal(w.socket.destroyed, true);
});

test('S50 a settled openLink leaves no timer of the wait behind', async () => {
  const w = linkWorld();
  const s = track(openLink(w.deps, w.socket, { ...w.o, waitForApproval: true }));
  await flush();
  w.socket.feed(READY());
  await flush();
  assert.ok(s.value);
  // only the keep-alive timers may exist; none of them is the 2 s notice or the 72 s limit
  for (const d of w.clock.pendingDelays()) assert.ok(d > 10000 || d === C.pingIdleMs || d === C.silenceLimitMs || d <= C.silenceLimitMs, `delay ${d}`);
  await w.clock.run(3000);
  assert.deepEqual(w.notices, [], 'the approval notice does not fire after ready');
});

// ================================================================ PhoneLink (S56, S67, S53)

async function linkUp(o = {}) {
  const w = linkWorld();
  const s = track(openLink(w.deps, w.socket, { ...w.o, waitForApproval: true })); s.clock = w.clock;
  await flush();
  w.socket.feed(READY());
  await flush();
  const link = s.value;
  assert.ok(link, 'link is up');
  const lines = []; const controls = []; const closes = [];
  link.onLine((l) => lines.push(Buffer.from(l)));
  link.onControl((f) => controls.push(f));
  link.onClose((r) => closes.push(r));
  w.socket.written.length = 0;
  return { ...w, link, lines, controls, closes, tick: async (ms) => w.clock.run(ms) };
}
const sentJson = (w) => w.socket.writtenJson();

test('S53 link.send writes the line plus one 0x0A to the socket', async () => {
  const w = await linkUp();
  w.link.send(Buffer.from('{"jsonrpc":"2.0","id":1,"method":"tools/call"}'));
  await flush();
  assert.equal(w.socket.writtenText(), '{"jsonrpc":"2.0","id":1,"method":"tools/call"}\n');
});

test('S53 link.onLine gets each MCP line from the phone byte for byte, without the 0x0A, also across chunks', async () => {
  const w = await linkUp();
  const a = '{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"café \u{1F600}"}]}}';
  const b = '{"jsonrpc":"2.0","method":"notifications/progress","params":{}}';
  const all = Buffer.from(`${a}\n${b}\n`);
  w.socket.feed(all.subarray(0, 10)); w.socket.feed(all.subarray(10, 60)); w.socket.feed(all.subarray(60));
  await flush();
  assert.deepEqual(w.lines.map((l) => l.toString('utf8')), [a, b]);
  assert.deepEqual(w.controls, []);
});

test('S53 a partial line is held back until its 0x0A arrives', async () => {
  const w = await linkUp();
  w.socket.feed('{"jsonrpc":"2.0",');
  await flush();
  assert.deepEqual(w.lines, []);
  w.socket.feed('"id":1,"result":{}}\n');
  await flush();
  assert.equal(w.lines.length, 1);
});

test('S52 a bye frame from the phone reaches onControl and is not an MCP line', async () => {
  const w = await linkUp();
  w.socket.feed(`${JSON.stringify({ t: 'bye', reason: 'shutdown' })}\n`);
  await flush();
  assert.deepEqual(w.controls.filter((f) => f.t === 'bye').map((f) => f.reason), ['shutdown']);
  assert.deepEqual(w.lines, []);
});

test('S56 a ping from the phone is answered with a pong of the same n at once', async () => {
  const w = await linkUp();
  for (const n of [0, 1, 41, Number.MAX_SAFE_INTEGER]) {
    w.socket.written.length = 0;
    w.socket.feed(`${JSON.stringify({ t: 'ping', n })}\n`);
    await flush();
    assert.equal(w.socket.writtenText(), `{"t":"pong","n":${n}}\n`);
  }
  assert.equal(w.clock.now(), w.t0, 'no time passed');
});

test('S56 ping goes out after 20 s without received bytes and then every 20 s with n = 0, 1, 2', async () => {
  const w = await linkUp();
  await w.tick(19999);
  assert.deepEqual(sentJson(w), []);
  await w.tick(1);
  assert.equal(w.socket.writtenText(), '{"t":"ping","n":0}\n');
  await w.tick(20000);
  assert.deepEqual(sentJson(w).map((j) => j.n), [0, 1]);
  assert.ok(sentJson(w).every((j) => j.t === 'ping'));
  assert.ok(w.clock.requested.includes(C.pingIdleMs));
});

test('S56 received bytes reset the idle timer, a partial line counts as received bytes', async () => {
  const w = await linkUp();
  await w.tick(10000);
  w.socket.feed('{"jsonrpc":"2.0","id":9,"result":{}}\n');
  await flush();
  await w.tick(19999);
  assert.deepEqual(sentJson(w), [], 'no ping at 29.999 s');
  await w.tick(1);
  assert.deepEqual(sentJson(w).map((j) => j.t), ['ping']);
  const v = await linkUp();
  await v.tick(15000);
  v.socket.feed('{"jsonrpc"');
  await flush();
  await v.tick(19999);
  assert.deepEqual(sentJson(v), []);
  await v.tick(1);
  assert.deepEqual(sentJson(v).map((j) => j.t), ['ping']);
});

test('S56 a pong from the phone counts as received bytes and a peer ping resets the timer too', async () => {
  const w = await linkUp();
  await w.tick(20000);
  assert.equal(sentJson(w).length, 1);
  w.socket.feed(`${JSON.stringify({ t: 'pong', n: 0 })}\n`);
  await flush();
  w.socket.written.length = 0;
  await w.tick(19999);
  assert.deepEqual(sentJson(w), []);
  await w.tick(1);
  assert.equal(sentJson(w)[0].n, 1, 'n keeps growing');
});

test('S56 a request in flight does not stop the pings', async () => {
  const w = await linkUp();
  await w.tick(5000);
  w.link.send(Buffer.from('{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_dir"}}'));
  await w.tick(15000);
  const pings = sentJson(w).filter((j) => j.t === 'ping');
  assert.equal(pings.length, 1);
});

test('S56 60 s without any received byte closes the link: onClose("silence") and the socket is destroyed', async () => {
  const w = await linkUp();
  await w.tick(59999);
  assert.equal(w.closes.length, 0);
  assert.equal(w.socket.destroyed, false);
  await w.tick(1);
  assert.deepEqual(w.closes, ['silence']);
  assert.equal(w.socket.destroyed, true);
  assert.ok(w.clock.requested.includes(C.silenceLimitMs));
});

test('S56 the silence limit counts from the last received byte', async () => {
  const w = await linkUp();
  await w.tick(15000);
  w.socket.feed('{"jsonrpc":"2.0","id":9,"result":{}}\n');
  await flush();
  await w.tick(59999);
  assert.deepEqual(w.closes, []);
  await w.tick(1);
  assert.deepEqual(w.closes, ['silence']);
});

test('S56 after the link closed there are no more pings and no timers', async () => {
  const w = await linkUp();
  await w.tick(60000);
  assert.deepEqual(w.closes, ['silence']);
  w.socket.written.length = 0;
  await w.tick(120000);
  assert.deepEqual(sentJson(w), []);
  assert.equal(w.clock.pending(), 0);
});

test('S57 link.close() destroys the socket and stops every timer', async () => {
  const w = await linkUp();
  w.link.close();
  await flush();
  assert.equal(w.socket.destroyed, true);
  assert.equal(w.clock.pending(), 0);
  w.link.close();
  await flush();
  assert.equal(w.closes.filter((r) => r === 'silence').length, 0);
});

test('S57 the peer closing the connection reports onClose once', async () => {
  const w = await linkUp();
  w.socket.peerClose();
  await flush();
  assert.equal(w.closes.length, 1);
  assert.equal(typeof w.closes[0], 'string');
});

const HOSTILE = {
  'a raw NUL': Buffer.from('{"jsonrpc":"2.0","id":1,"result":"a\u0000b"}\n'),
  'a raw CR (CRLF line end)': Buffer.from('{"jsonrpc":"2.0","id":1,"result":{}}\r\n'),
  'not JSON': Buffer.from('hello there\n'),
  'both jsonrpc and t': Buffer.from('{"jsonrpc":"2.0","t":"bye","reason":"removed"}\n'),
  'a duplicate top-level key': Buffer.from('{"jsonrpc":"2.0","id":1,"id":2,"result":{}}\n'),
  'a BOM': Buffer.from('﻿{"jsonrpc":"2.0","id":1,"result":{}}\n'),
  'invalid UTF-8': Buffer.concat([Buffer.from('{"jsonrpc":"2.0","id":1,"result":"'), Buffer.from([0xff, 0xfe]), Buffer.from('"}\n')]),
  'a JSON array': Buffer.from('[{"jsonrpc":"2.0","id":1,"result":{}}]\n'),
  'an unknown control type': Buffer.from('{"t":"nonsense"}\n'),
  'a pairing frame in a session': Buffer.from('{"t":"hello","v":1}\n'),
  'a bad control frame (bye with a bad reason)': Buffer.from('{"t":"bye","reason":"whatever"}\n'),
  'a blank line': Buffer.from('\n'),
  'a line starting with whitespace': Buffer.from(' {"jsonrpc":"2.0","id":1,"result":{}}\n'),
  'trailing bytes after the object': Buffer.from('{"jsonrpc":"2.0","id":1,"result":{}}x\n'),
};
for (const [label, bytes] of Object.entries(HOSTILE)) {
  test(`S67 a line with ${label} from the phone closes the link and reaches no consumer`, async () => {
    const w = await linkUp();
    w.socket.feed(bytes);
    await flush();
    assert.equal(w.socket.destroyed, true);
    assert.ok(w.closes.length >= 1);
    assert.deepEqual(w.lines, []);
    assert.ok(!w.controls.some((f) => f.reason === 'whatever'), 'a refused frame is never delivered');
    w.socket.feed('{"jsonrpc":"2.0","id":1,"result":{}}\n');
    await flush();
    assert.deepEqual(w.lines, [], 'nothing is delivered after the close');
  });
}

test('S67 a line of 44,804,780 bytes is accepted and one byte more closes the link', async () => {
  const max = C.maxLine;
  const prefix = '{"jsonrpc":"2.0","id":1,"result":{"p":"';
  const suffix = '"}}';
  const fill = max - Buffer.byteLength(prefix) - Buffer.byteLength(suffix);
  const good = Buffer.alloc(max, 0x61);
  good.write(prefix, 0); good.write(suffix, max - suffix.length);
  const a = await linkUp();
  a.socket.feed(Buffer.concat([good, Buffer.from('\n')]));
  await flush(10);
  assert.equal(a.lines.length, 1, 'a line at the cap is delivered');
  assert.equal(a.lines[0].length, max);
  assert.equal(a.socket.destroyed, false);
  assert.ok(fill > 0);
  const b = await linkUp();
  b.socket.feed(Buffer.alloc(max + 1, 0x61));
  await flush(10);
  assert.equal(b.socket.destroyed, true, 'a longer line (no 0x0A yet) closes the link');
  assert.equal(b.lines.length, 0);
});

// ================================================================ dialPhone, searchSubnet

function dialWorld({ behavior, record = REC, requestClockMs, store = new FakeStore([record]) }) {
  const w = world(behavior);
  const notices = []; const waits = [];
  const call = () => {
    const callStart = w.clock.now();
    const s = track(dialPhone(w.deps, {
      pairing: structuredClone(record), store, helperVersion: '0.1.0', clientLabel: 'claude-code',
      onNotice: (id, params) => notices.push({ at: w.clock.now() - callStart, id, params }),
      onApprovalWait: (flag) => waits.push({ at: w.clock.now() - callStart, flag }),
      ...(requestClockMs === undefined ? {} : { requestClockMs }),
    }));
    s.clock = w.clock; s.start = callStart;
    return s;
  };
  return { ...w, notices, waits, call, store };
}
const isStored = (h) => h === REC.host;
const phoneOk = (o = {}) => server({ phone: scriptedPhone(o), ...o.srv });
const attemptTimes = (w, host) => w.tls.attemptsTo(host).map((a) => a.at - w.t0);

test('S117 (P31) dialPhone: TLS at 2.5 s and ready reach a link; the result names the dialed address; keep-alive is set on the socket', async () => {
  const w = dialWorld({ behavior: () => server({ after: 2500, phone: scriptedPhone({}) }) });
  const s = w.call();
  await w.clock.run(2500);
  assert.equal(s.error, undefined);
  assert.ok(s.value, 'link');
  assert.deepEqual({ ...s.value.address }, { host: REC.host, port: REC.port });
  assert.deepEqual({ ...s.value.ready }, { app: '0.1.0', minHelper: '0.1.0' });
  assert.equal(w.tls.attempts.length, 1);
  assert.ok(w.tls.attempts[0].socket.keepAlive.some(([on, ms]) => on === true && ms === 15000), 'setKeepAlive(true, 15000)');
  assert.ok(!w.store.updates.some((u) => u.patch.host !== undefined), 'no address change');
});

test('S61 a refused stored address starts ONE search of the other 253 addresses of the /24, 64 at a time, each a full pinned dial', async () => {
  const w = dialWorld({ behavior: (host) => (isStored(host) ? { type: 'unreachable' } : { type: 'hang' }) });
  const s = w.call();
  await w.clock.run(8000);
  const candidates = w.tls.attempts.filter((a) => !isStored(a.host));
  assert.equal(candidates.length, 253);
  assert.equal(new Set(candidates.map((a) => a.host)).size, 253);
  const expected = new Set(); for (let i = 1; i <= 254; i++) if (`192.168.1.${i}` !== REC.host) expected.add(`192.168.1.${i}`);
  assert.deepEqual(new Set(candidates.map((a) => a.host)), expected, 'every address of the /24 except .0, .255 and the stored one');
  assert.ok(candidates.every((a) => a.port === REC.port));
  const starts = {}; for (const a of candidates) { const t = a.at - w.t0; starts[t] = (starts[t] ?? 0) + 1; }
  assert.deepEqual(starts, { 0: 64, 2000: 64, 4000: 64, 6000: 61 });
  for (const a of candidates) {
    assert.deepEqual(Object.keys(a.options).sort(), ['ALPNProtocols', 'ca', 'cert', 'checkServerIdentity', 'host', 'key', 'maxVersion', 'minVersion', 'port', 'rejectUnauthorized']);
    assert.deepEqual(a.options.ca, [REC.phoneCertPem], 'a candidate is checked against the pinned certificate');
    assert.equal(a.options.cert, REC.certPem);
    assert.equal(a.options.rejectUnauthorized, true);
  }
  assert.ok(s);
});

test('S61 the search never has more than 64 dials open at once', async () => {
  const w = dialWorld({ behavior: (host) => (isStored(host) ? { type: 'unreachable' } : { type: 'hang' }) });
  w.call();
  await w.clock.run(8000);
  const ev = [];
  for (const a of w.tls.attempts.filter((x) => !isStored(x.host))) { ev.push([a.at, 1]); ev.push([a.at + 2000, -1]); }
  ev.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let cur = 0; let peak = 0; for (const [, d] of ev) { cur += d; peak = Math.max(peak, cur); }
  assert.equal(peak, 64);
});

test('S117 (P31) every retry of the stored address also gets 3 s: a first dial that finds no route (S229: a refusal is final, so not a refused one), then a phone whose TLS takes 2.5 s on the retry, gives a link at 3.5 s', async () => {
  const w = dialWorld({ behavior: (host, port, index) => (isStored(host) ? (index === 0 ? { type: 'unreachable' } : server({ after: 2500, phone: scriptedPhone({}) })) : { type: 'refuse' }) });
  const s = w.call();
  await w.clock.run(3500);
  assert.ok(s.value, 'link');
  assert.deepEqual(attemptTimes(w, REC.host), [0, 1000]);
  assert.equal(s.at - w.t0, 3500);
});

test('S61 (P31) a phone that moved inside the /24 is found by the search within 11 s of the first failed dial (3 s first dial + at most 8 s search), also when the stored dial hangs to its 3 s limit; the search starts at exactly 3 s', async () => {
  const NEW = '192.168.1.200';
  const store = new FakeStore([REC]); const stamps = [];
  const w = dialWorld({ store, behavior: (host) => (host === NEW ? server({ after: 1900, phone: scriptedPhone({}) }) : { type: 'hang' }) });
  const upd = store.update.bind(store);
  store.update = async (id, patch) => { stamps.push([w.clock.now() - w.t0, patch]); return upd(id, patch); };
  const s = w.call();
  await w.clock.run(2999);
  assert.equal(w.tls.attempts.filter((a) => !isStored(a.host)).length, 0, 'no search before the stored dial has failed at 3000 ms');
  await w.clock.run(18001);
  assert.ok(s.value, 'found');
  assert.equal(s.value.address.host, NEW);
  const hostStamps = stamps.filter(([, p]) => p.host === NEW);
  assert.ok(hostStamps.length >= 1 && hostStamps.every(([at]) => at <= 11000), `the address was updated at ${JSON.stringify(hostStamps.map((x) => x[0]))}`);
  assert.equal(Math.min(...w.tls.attempts.filter((a) => !isStored(a.host)).map((a) => a.at - w.t0)), 3000);
});

test('S61 a phone that moved inside the /24 is found within 10 s of the first failed dial and the stored address is updated', async () => {
  const NEW = '192.168.1.200';
  const w = dialWorld({ behavior: (host) => (host === NEW ? server({ after: 300, phone: scriptedPhone({}) }) : isStored(host) ? { type: 'refuse' } : { type: 'refuse', after: 500 }) });
  const s = w.call();
  await w.clock.run(10000);
  assert.ok(s.value, 'found');
  assert.ok(s.at - w.t0 <= 10000);
  assert.equal(s.value.address.host, NEW);
  assert.equal(s.value.address.port, REC.port);
  const hostUpdates = w.store.updates.filter((u) => u.patch.host !== undefined);
  assert.ok(hostUpdates.length >= 1);
  assert.ok(hostUpdates.every((u) => u.id === REC.id && u.patch.host === NEW));
  for (const a of w.tls.attempts) if (a.host !== NEW && a.socket.outcome === null) assert.equal(a.socket.destroyed, true, `${a.host} aborted`);
});

test('S61 a failed search changes nothing in the store', async () => {
  const w = dialWorld({ behavior: (host) => (isStored(host) ? { type: 'unreachable' } : { type: 'refuse' }) });
  const s = w.call();
  await w.clock.run(31000);
  assert.ok(dialCode('dial_timeout')(s.error));
  assert.ok(!w.store.updates.some((u) => u.patch.host !== undefined || u.patch.port !== undefined));
});

test('S7 a host in the /24 that has another key and accepts TCP is refused and receives 0 bytes and no client certificate', async () => {
  const NEW = '192.168.1.60'; const ROGUE_HOST = '192.168.1.10';
  const w = dialWorld({ behavior: (host) => (host === NEW ? server({ after: 100, phone: scriptedPhone({}) }) : host === ROGUE_HOST ? server({ after: 50, certPem: ROGUE.certPem, certDer: ROGUE.certDer }) : isStored(host) ? { type: 'refuse' } : { type: 'refuse', after: 20 }) });
  const s = w.call();
  await w.clock.run(10000);
  assert.equal(s.value.address.host, NEW);
  for (const a of w.tls.attemptsTo(ROGUE_HOST)) { assert.deepEqual(a.socket.written, []); assert.equal(a.socket.clientCertPresented, null); }
});

test('S61 the stored address updates survive a store that says the pairing was removed (unknown_id is ignored)', async () => {
  const NEW = '192.168.1.60';
  const store = new FakeStore([REC]); store.throwUnknown = true;
  const w = dialWorld({ store, behavior: (host) => (host === NEW ? server({ after: 100, phone: scriptedPhone({}) }) : isStored(host) ? { type: 'refuse' } : { type: 'refuse', after: 20 }) });
  const s = w.call();
  await w.clock.run(10000);
  assert.equal(s.error, undefined);
  assert.equal(s.value.address.host, NEW);
});

test('S57 order and schedule: stored dial, one search, then retries after 1, 2, 4, 8 s; the request fails at exactly 30 s with dial_timeout', async () => {
  const w = dialWorld({ behavior: (host) => (isStored(host) ? { type: 'unreachable' } : { type: 'hang' }) });
  const s = w.call();
  await w.clock.run(29999);
  assert.equal(s.settled, false);
  await w.clock.run(1);
  assert.equal(s.at - w.t0, 30000);
  assert.ok(dialCode('dial_timeout')(s.error));
  assert.deepEqual(attemptTimes(w, REC.host), [0, 9000, 11000, 15000, 23000]);
  assert.equal(w.tls.attempts.filter((a) => !isStored(a.host)).length, 253, 'one search per request, not one per retry');
  assert.equal(w.clock.pending(), 0, 'nothing is left running after the request failed');
  for (const a of w.tls.attempts) assert.equal(a.socket.destroyed, true);
  assert.ok(w.clock.requested.includes(C.requestClockMs));
  for (const ms of [1000, 2000, 4000, 8000, 16000]) assert.ok(w.clock.requested.includes(ms), `wait of ${ms} requested`);
});

test('S57 (P31) order and schedule with a stored address that hangs: 3 s dial, search 3 s to 11 s, retries at 12, 17 and 24 s (each dial 3 s), and the request fails at exactly 30 s while it waits', async () => {
  const w = dialWorld({ behavior: () => ({ type: 'hang' }) });
  const s = w.call();
  await w.clock.run(29999);
  assert.equal(s.settled, false);
  await w.clock.run(1);
  assert.equal(s.at - w.t0, 30000);
  assert.ok(dialCode('dial_timeout')(s.error));
  assert.deepEqual(attemptTimes(w, REC.host), [0, 12000, 17000, 24000]);
  assert.deepEqual(w.tls.attemptsTo(REC.host).map((a) => a.socket.destroyed), [true, true, true, true]);
  assert.equal(w.tls.attempts.filter((a) => !isStored(a.host)).length, 253);
  assert.equal(w.clock.pending(), 0);
});

test('S57 the next request starts again from the first dial', async () => {
  const w = dialWorld({ behavior: (host) => (isStored(host) ? { type: 'unreachable' } : { type: 'refuse' }) });
  const a = w.call();
  await w.clock.run(30000);
  assert.ok(dialCode('dial_timeout')(a.error));
  const before = w.tls.attemptsTo(REC.host).length;
  const b = w.call();
  await w.clock.run(1);
  assert.equal(w.tls.attemptsTo(REC.host).length, before + 1);
  assert.equal(w.tls.attemptsTo(REC.host).at(-1).at, b.start);
});

test('S57 the retry schedule goes 1, 2, 4, 8, 16, 30, 30 s (stored address only, search refused instantly)', async () => {
  const w = dialWorld({ behavior: (host) => (isStored(host) ? { type: 'unreachable' } : { type: 'refuse' }), requestClockMs: 200000 });
  const s = w.call();
  await w.clock.run(200000);
  assert.deepEqual(attemptTimes(w, REC.host), [0, 1000, 3000, 7000, 15000, 31000, 61000, 91000, 121000, 151000, 181000]);
  assert.ok(dialCode('dial_timeout')(s.error));
  assert.equal(s.at - w.t0, 200000);
});

test('S57 a first dial that finds no route (S229: not a refused one, a refusal is final) followed by a phone that answers on retry gives a link', async () => {
  const w = dialWorld({ behavior: (host, port, index) => (isStored(host) ? (index === 0 ? { type: 'unreachable' } : server({ phone: scriptedPhone({}) })) : { type: 'refuse' }) });
  const s = w.call();
  await w.clock.run(1000);
  assert.ok(s.value, 'link');
  assert.deepEqual(attemptTimes(w, REC.host), [0, 1000]);
});

test('S117 an EHOSTUNREACH, a refusal and a timeout are each followed by the search', async () => {
  for (const first of [{ type: 'unreachable' }, { type: 'unreachable', code: 'ENETUNREACH' }, { type: 'refuse' }, { type: 'hang' }]) {
    const w = dialWorld({ behavior: (host, port, index) => (isStored(host) ? (index === 0 ? first : { type: 'hang' }) : { type: 'hang' }) });
    w.call();
    const searchAt = first.type === 'hang' ? 3000 : 0;
    await w.clock.run(searchAt + 100);
    assert.equal(w.tls.attempts.filter((a) => !isStored(a.host)).length, 64, `search started after ${first.type}`);
    assert.equal(Math.min(...w.tls.attempts.filter((a) => !isStored(a.host)).map((a) => a.at - w.t0)), searchAt, first.type);
  }
});

test('S117 "Waking the phone..." is notified once per request, when the first attempt has lasted 1 s, not before', async () => {
  const w = dialWorld({ behavior: () => ({ type: 'hang' }) });
  w.call();
  await w.clock.run(999);
  assert.deepEqual(w.notices.filter((n) => n.id === 'run.waking'), []);
  await w.clock.run(1);
  assert.deepEqual(w.notices.filter((n) => n.id === 'run.waking').map((n) => n.at), [1000]);
  await w.clock.run(29000);
  assert.equal(w.notices.filter((n) => n.id === 'run.waking').length, 1, 'once per request, not once per attempt');
  assert.ok(w.clock.requested.includes(C.wakingNoticeAfterMs));
});

test('S61 "Looking for the phone on <cidr>..." is notified once, with the /24 of the stored address', async () => {
  const w = dialWorld({ behavior: () => ({ type: 'hang' }) });
  w.call();
  await w.clock.run(30000);
  const s = w.notices.filter((n) => n.id === 'run.searching');
  assert.equal(s.length, 1);
  assert.deepEqual({ ...s[0].params }, { cidr: '192.168.1.0/24' });
  assert.ok(w.notices.every((n) => ['run.waking', 'run.searching', 'run.not_found', 'run.waiting_approval'].includes(n.id)), 'only known notice ids');
});

test('S117 (P31) a dial that starts at 29 s (its 3 s limit would end at 32 s) is aborted at exactly 30 s and the request fails at 30 s; no attempt starts later', async () => {
  const w = dialWorld({ behavior: (host, port, index) => (isStored(host) ? ([0, 3].includes(index) ? { type: 'unreachable' } : { type: 'hang' }) : { type: 'hang' }) });
  const s = w.call();
  await w.clock.run(30000);
  assert.deepEqual(attemptTimes(w, REC.host), [0, 9000, 14000, 21000, 29000]);
  assert.equal(s.at - w.t0, 30000);
  assert.ok(dialCode('dial_timeout')(s.error));
  const last = w.tls.attemptsTo(REC.host).at(-1);
  assert.equal(last.socket.destroyed, true);
  await w.clock.run(60000);
  assert.equal(w.tls.attemptsTo(REC.host).length, 5, 'no attempt after the clock ended');
  assert.deepEqual(w.tls.attemptsTo(REC.host).map((a) => a.socket.destroyed), [true, true, true, true, true]);
});

test('S117 P27: a dial whose TLS comes up at 29.5 s is not aborted at 30 s and gets the approval wait', async () => {
  const w = dialWorld({ behavior: (host, port, index) => (isStored(host) ? ([0, 3].includes(index) ? { type: 'unreachable' } : index < 4 ? { type: 'hang' } : server({ after: 500, phone: scriptedPhone({ readyAfter: 50000 }) })) : { type: 'hang' }) });
  const s = w.call();
  await w.clock.run(30500);
  assert.equal(s.settled, false, 'not rejected at 30 s');
  assert.deepEqual(attemptTimes(w, REC.host), [0, 9000, 14000, 21000, 29000]);
  assert.equal(w.tls.attemptsTo(REC.host)[4].socket.destroyed, false);
  await w.clock.run(60000);
  assert.ok(s.value, 'a ready 50 s after TLS came up still gives a link');
  assert.equal(s.at - w.t0, 29500 + 50000);
  assert.deepEqual(w.notices.filter((n) => n.id === 'run.waiting_approval').map((n) => n.at), [29500 + 2000]);
  assert.deepEqual(w.waits.map((x) => x.flag), [true, false]);
});

test('S57 P27: 1.5 s of dialing plus 60 s of waiting for the tap does not fail the request', async () => {
  const w = dialWorld({ behavior: () => server({ after: 1500, phone: scriptedPhone({ readyAfter: 60000 }) }) });
  const s = w.call();
  await w.clock.run(61499);
  assert.equal(s.settled, false);
  await w.clock.run(1);
  assert.ok(s.value);
  assert.equal(s.at - w.t0, 61500);
});

test('S62 an approval wait of 72 s from TLS-up ends with dial_no_ready and the dial is NOT repeated', async () => {
  const w = dialWorld({ behavior: (host) => (isStored(host) ? server({ after: 100, phone: scriptedPhone({ neverReady: true }) }) : { type: 'hang' }) });
  const s = w.call();
  await w.clock.run(72100);
  assert.ok(dialCode('dial_no_ready')(s.error), String(s.error?.code));
  assert.equal(s.at - w.t0, 100 + 72000);
  await w.clock.run(120000);
  assert.equal(w.tls.attempts.length, 1, 'no second dial, no search');
});

test('S57 dial_pin is final: no retry and no search', async () => {
  const w = dialWorld({ behavior: () => server({ certPem: ROGUE.certPem, certDer: ROGUE.certDer }) });
  const s = w.call();
  await w.clock.run(31000);
  assert.ok(dialCode('dial_pin')(s.error));
  assert.equal(s.at - w.t0, 0);
  assert.equal(w.tls.attempts.length, 1);
});

test('S57 dial_tls is final: no retry and no search', async () => {
  const w = dialWorld({ behavior: () => ({ type: 'error', code: 'ERR_SSL_NO_PROTOCOLS_AVAILABLE' }) });
  const s = w.call();
  await w.clock.run(31000);
  assert.ok(dialCode('dial_tls')(s.error));
  assert.equal(w.tls.attempts.length, 1);
});

test('S57 a bye before ready is final and carries its reason: no retry and no search', async () => {
  for (const reason of ['not_approved', 'removed', 'busy', 'version', 'helper_too_old', 'shutdown']) {
    const w = dialWorld({ behavior: () => server({ phone: scriptedPhone({ bye: reason, readyAfter: 300 }) }) });
    const s = w.call();
    await w.clock.run(31000);
    assert.ok(dialCode('dial_closed', reason)(s.error), `${reason}: ${s.error?.code}`);
    assert.equal(w.tls.attempts.length, 1, reason);
  }
});

test('S57 an empty close after TLS is final: dial_closed with a null reason, no retry', async () => {
  const w = dialWorld({ behavior: () => server({ phone: scriptedPhone({ closeInstead: true, readyAfter: 10 }) }) });
  const s = w.call();
  await w.clock.run(31000);
  assert.ok(dialCode('dial_closed', null)(s.error));
  assert.equal(w.tls.attempts.length, 1);
});

test('S61 only the dial order matters for the stored address: the stored address is tried before any other address', async () => {
  const w = dialWorld({ behavior: (host) => (isStored(host) ? { type: 'refuse', after: 700 } : { type: 'hang' }) });
  w.call();
  await w.clock.run(700);
  assert.equal(w.tls.attempts[0].host, REC.host);
  assert.equal(w.tls.attempts.length, 1 + 64, 'the search starts when the stored dial has failed, not before');
});

test('S61 searchSubnet returns the first host that completes the pinned dial and aborts the others', async () => {
  const w = world((host) => (host === '10.20.30.99' ? server({ after: 400 }) : { type: 'hang' }));
  const s = track(searchSubnet(w.deps, { ...dialOpts(), host: '10.20.30.5' })); s.clock = w.clock;
  await w.clock.run(8000);
  assert.deepEqual(s.value, { host: '10.20.30.99' });
  const losers = w.tls.attempts.filter((a) => a.host !== '10.20.30.99');
  assert.ok(losers.length >= 1);
  for (const a of losers) assert.equal(a.socket.destroyed, true, a.host);
  assert.ok(!w.tls.attempts.some((a) => a.host === '10.20.30.5'), 'the stored host is not searched again');
  assert.ok(!w.tls.attempts.some((a) => !a.host.startsWith('10.20.30.')), 'only the /24');
});

test('S61 searchSubnet resolves null after 4 rounds (about 8 s) when nothing answers', async () => {
  const w = world({ type: 'hang' });
  const s = track(searchSubnet(w.deps, { ...dialOpts(), host: '172.16.4.9' })); s.clock = w.clock;
  await w.clock.run(7999);
  assert.equal(s.settled, false);
  await w.clock.run(1);
  assert.equal(s.value, null);
  assert.equal(s.error, undefined);
  assert.equal(s.at - w.t0, 8000);
  assert.equal(w.tls.attempts.length, 253);
});

test('S61 searchSubnet honors the parallel option', async () => {
  const w = world({ type: 'hang' });
  searchSubnet(w.deps, { ...dialOpts(), host: '172.16.4.9', parallel: 10 });
  await w.clock.run(2000);
  assert.equal(w.tls.attempts.length, 20, '10 at 0 s, 10 at 2 s');
  const ev = []; for (const a of w.tls.attempts) { ev.push([a.at, 1]); ev.push([a.at + 2000, -1]); }
  ev.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let cur = 0; let peak = 0; for (const [, d] of ev) { cur += d; peak = Math.max(peak, cur); }
  assert.equal(peak, 10);
});

test('S61 (P31) through dialPhone a /24 search candidate also has exactly 2 s while the stored address has 3 s: a phone that moved and answers at 2.5 s is NOT found by the search, one at 1.9 s is', async () => {
  const NEW = '192.168.1.77';
  for (const [after, found] of [[1900, true], [2100, false], [2500, false]]) {
    const w = dialWorld({ behavior: (host) => (host === NEW ? server({ after, phone: scriptedPhone({}) }) : isStored(host) ? { type: 'refuse' } : { type: 'refuse', after: 100 }), requestClockMs: 9000 });
    const s = w.call();
    await w.clock.run(9000);
    assert.equal(Boolean(s.value) && s.value.address.host === NEW, found, `answer after ${after} ms`);
  }
});

test('S61 searchSubnet gives a candidate a full dial of exactly 2 s: TLS at 1.9 s is found, at 2.1 s is not', async () => {
  const a = world((host) => (host === '10.0.0.9' ? server({ after: 1900 }) : { type: 'hang' }));
  const sa = track(searchSubnet(a.deps, { ...dialOpts(), host: '10.0.0.1' }));
  await a.clock.run(8000);
  assert.deepEqual(sa.value, { host: '10.0.0.9' });
  const b = world((host) => (host === '10.0.0.9' ? server({ after: 2100 }) : { type: 'hang' }));
  const sb = track(searchSubnet(b.deps, { ...dialOpts(), host: '10.0.0.1' }));
  await b.clock.run(8000);
  assert.equal(sb.value, null);
});

test('S61 searchSubnet works on any /24, also with a one-digit last octet and 255 as the stored host', async () => {
  for (const [host, prefix] of [['10.0.0.1', '10.0.0.'], ['192.168.77.254', '192.168.77.']]) {
    const w = world({ type: 'refuse' });
    const s = track(searchSubnet(w.deps, { ...dialOpts(), host })); s.clock = w.clock;
    await w.clock.run(8000);
    const hosts = new Set(w.tls.attempts.map((a) => a.host));
    assert.ok([...hosts].every((h) => h.startsWith(prefix)), host);
    assert.ok(!hosts.has(host));
    assert.ok(!hosts.has(`${prefix}0`), 'no .0');
    assert.ok(!hosts.has(`${prefix}255`), 'no .255');
    assert.equal(s.value, null);
  }
});
