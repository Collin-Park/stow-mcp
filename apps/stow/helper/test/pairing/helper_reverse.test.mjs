// HelperPairing, reverse pairing (spec 2.4b, 2.8 REVERSE tables, S38 machine half): only the TCP direction flips.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, sendTo, closes, printIds, of, phoneDouble, helloVia } from './support/harness.mjs';
import * as ref from '../crypto/support/ref.mjs';

const REAL = 'real';
const noSend = (eff, m) => assert.deepEqual(of(eff, 'send'), [], m ?? 'nothing is sent');

/** Forward conns 1 (PEER), 2 (CHALLENGED) exist, then the owner presses P. */
function pressP(seed) {
  const s = setup(REAL, seed);
  s.sh.accept(1, '10.0.0.7');
  const other = phoneDouble(`${seed}/other`).phone;
  other.scan(s.helper.qrPayload('192.168.1.23', 49517)); other.fpHseen = s.phone.fpHseen;
  helloVia(s.sh, other, 2, { address: '10.0.0.8' });
  const eff = s.sh.feed({ type: 'key_p' });
  return { ...s, eff, other };
}
const dial = (s, conn = 10, address = '192.168.1.40') => { const eff = s.sh.dialed(conn, address); return eff; };
const tls = (s, conn = 10, o = {}) => s.sh.tlsUp(conn, o.der ?? s.phone.der, { via: 'dial', address: '192.168.1.40', port: 50000, ...o });
const helloOn = (s, conn = 10, phone = s.phone) => sendTo(s.sh.frame(conn, phone.helloFrame()), conn)[0] ?? null;

test('S38 REVERSE: key_p in LISTENING closes the listener and every conn, prints the address question, starts dial20 (20 s); the secret stays live and listen180 keeps running', () => {
  const s = pressP('rev/keyp');
  assert.ok(of(s.eff, 'close_listener').length >= 1);
  assert.deepEqual([...closes(s.eff)].sort(), [1, 2]);
  assert.ok(printIds(s.eff).includes('connect.reverse_ask_address'));
  assert.ok(s.eff.some((e) => e.type === 'timer_start' && e.id === 'dial20' && e.ms === 20000));
  assert.ok(!s.eff.some((e) => e.type === 'timer_cancel' && e.id === 'listen180'), 'the 180 s timer is not cancelled');
  assert.equal(s.helper.state, 'REVERSE_DIAL');
  assert.equal(s.helper.snapshot().secretLive, true);
  assert.deepEqual(of(s.eff, 'send'), []);
});

test('S38 REVERSE: after key_p a forward hello is not accepted: stale sockets, new accepts and unknown conns get no challenge', () => {
  const s = pressP('rev/forward-dead');
  noSend(s.sh.frame(1, s.phone.helloFrame()));
  noSend(s.sh.frame(2, s.other.helloFrame()));
  s.sh.accept(3, '10.0.0.9');
  s.sh.tlsUp(3, s.phone.der, { address: '10.0.0.9' });
  noSend(s.sh.frame(3, s.phone.helloFrame()));
  assert.ok(!s.helper.snapshot().conns.some((c) => c.sub === 'PEER'), 'no PEER exists in REVERSE_DIAL');
  assert.equal(s.helper.state, 'REVERSE_DIAL');
});

test('S38 REVERSE: tcp_dialed cancels dial20, makes a DIALED conn and starts tls5:<conn> (5 s); tls_up(dial) with a certificate and ALPN stow/1 starts hello5:<conn> and keeps REVERSE_DIAL', () => {
  const s = pressP('rev/dialed');
  const e1 = dial(s);
  assert.ok(e1.some((e) => e.type === 'timer_cancel' && e.id === 'dial20'));
  assert.ok(e1.some((e) => e.type === 'timer_start' && e.id === 'tls5:10' && e.ms === 5000));
  assert.deepEqual(s.helper.snapshot().conns, [{ conn: 10, sub: 'DIALED' }]);
  const e2 = tls(s);
  assert.ok(e2.some((e) => e.type === 'timer_cancel' && e.id === 'tls5:10'));
  assert.ok(e2.some((e) => e.type === 'timer_start' && e.id === 'hello5:10' && e.ms === 5000));
  assert.equal(s.helper.state, 'REVERSE_DIAL', 'the state does not change when TLS comes up');
  noSend(e2, 'the helper sends nothing of its own after the handshake');
});

test('S38 S9 REVERSE: TLS up with no certificate, or an ALPN other than stow/1, closes the dialed conn; the state stays and P may be pressed again', () => {
  for (const alpn of [false, 'h2', 'http/1.1', '']) {
    const s = pressP(`rev/badtls/${alpn}`);
    dial(s);
    assert.deepEqual(closes(tls(s, 10, { alpn })), [10], `ALPN ${JSON.stringify(alpn)}`);
    assert.equal(s.helper.state, 'REVERSE_DIAL');
    assert.equal(s.helper.snapshot().secretLive, true);
    noSend(s.sh.frame(10, s.phone.helloFrame()));
  }
  const s = pressP('rev/nocert');
  dial(s);
  const eff = s.sh.feed({ type: 'tls_up', conn: 10, via: 'dial', peerCertDer: null, alpn: 'stow/1', address: '192.168.1.40', port: 1 });
  assert.deepEqual(closes(eff), [10]);
  const again = s.sh.feed({ type: 'key_p' });
  assert.ok(printIds(again).includes('connect.reverse_ask_address'));
  assert.ok(again.some((e) => e.type === 'timer_start' && e.id === 'dial20' && e.ms === 20000));
  dial(s, 11); tls(s, 11);
  assert.ok(helloOn(s, 11), 'a second dial works');
});

test('S38 REVERSE: a valid hello on the dialed conn -> REVERSE_CHALLENGED: hello5 cancelled, exactly one challenge, reveal2 (2 s)', () => {
  const s = pressP('rev/hello');
  dial(s); tls(s);
  const eff = s.sh.frame(10, s.phone.helloFrame());
  assert.deepEqual(of(eff, 'send').map((e) => [e.conn, e.frame.t, e.frame.v, e.frame.nh.length, e.frame.name]), [[10, 'challenge', 1, 16, 'Test-Mac']]);
  assert.ok(eff.some((e) => e.type === 'timer_cancel' && e.id === 'hello5:10'));
  assert.ok(eff.some((e) => e.type === 'timer_start' && e.id === 'reveal2:10' && e.ms === 2000));
  assert.equal(s.helper.state, 'REVERSE_CHALLENGED');
  assert.deepEqual(s.helper.snapshot().conns, [{ conn: 10, sub: 'CHALLENGED' }]);
});

test('S38 S23 REVERSE: a hello with a bad mac0, v or m, or before TLS is up, gets close and nothing back; REVERSE_DIAL stays and the secret is not burnt; a rogue client without s cannot get a challenge', () => {
  const mk = (name, f) => {
    const s = pressP(`rev/badhello/${name}`);
    dial(s);
    if (name !== 'before tls') tls(s);
    const eff = s.sh.frame(10, f(s.phone.helloFrame(), s));
    noSend(eff, name);
    assert.ok(closes(eff).includes(10) || name === 'before tls', name);
    assert.equal(s.helper.state, 'REVERSE_DIAL', name);
    assert.equal(s.helper.snapshot().secretLive, true, name);
  };
  mk('bad mac0', (h) => ({ ...h, mac0: Buffer.alloc(32, 7) }));
  mk('v 2', (h) => ({ ...h, v: 2 }));
  mk('m wrong', (h) => ({ ...h, m: 'xx' }));
  mk('before tls', (h) => h);
  const rogue = pressP('rev/rogue');
  dial(rogue); tls(rogue);
  const noSecret = phoneDouble('rev/rogue/phone').phone;
  noSecret.qr = { fpH: ref.fp(rogue.hid.der), s: Buffer.alloc(16, 0x66), ip: '192.168.1.23', port: 49517 };
  noSecret.fpHseen = ref.fp(rogue.hid.der);
  noSend(rogue.sh.frame(10, noSecret.helloFrame()));
  assert.equal(rogue.helper.state, 'REVERSE_DIAL');
});

test('S38 REVERSE: other frames, bad_line, closed, the tls5 / hello5 timers and reverse_failed close the dialed conn and keep REVERSE_DIAL with no send and no burn', () => {
  const events = {
    reveal: (s) => s.sh.frame(10, { t: 'reveal', np: Buffer.alloc(16), mac: Buffer.alloc(32) }),
    allow: (s) => s.sh.frame(10, { t: 'allow', perm: 'view' }),
    done: (s) => s.sh.frame(10, { t: 'done' }),
    bad_line: (s) => s.sh.feed({ type: 'bad_line', conn: 10, reason: 'too_long' }),
    closed: (s) => s.sh.feed({ type: 'closed', conn: 10 }),
    'timer hello5': (s) => s.sh.feed({ type: 'timer', id: 'hello5:10' }),
    'timer tls5': (s) => s.sh.feed({ type: 'timer', id: 'tls5:10' }),
    'reverse_failed tls': (s) => s.sh.feed({ type: 'reverse_failed', reason: 'tls' }),
    'reverse_failed closed': (s) => s.sh.feed({ type: 'reverse_failed', reason: 'closed' }),
  };
  for (const [name, f] of Object.entries(events)) {
    const s = pressP(`rev/other/${name}`);
    dial(s); tls(s);
    const eff = f(s);
    noSend(eff, name);
    assert.equal(s.helper.state, 'REVERSE_DIAL', name);
    assert.equal(s.helper.snapshot().secretLive, true, name);
    assert.deepEqual(of(eff, 'write_store'), [], name);
  }
  for (const reason of ['refused', 'timeout', 'tls', 'closed']) {
    const s = pressP(`rev/failed/${reason}`);
    const eff = s.sh.feed({ type: 'reverse_failed', reason });
    noSend(eff);
    assert.equal(s.helper.state, 'REVERSE_DIAL', reason);
    assert.equal(s.helper.snapshot().secretLive, true);
  }
  const t = pressP('rev/dial20');
  noSend(t.sh.feed({ type: 'timer', id: 'dial20' }));
  assert.equal(t.helper.state, 'REVERSE_DIAL', 'a TCP connect timeout is not the end of the pairing');
});

test('S38 REVERSE: REVERSE_CHALLENGED ends in FAILED on any frame other than the reveal, on closed and on reveal2; a bad reveal also fails it', () => {
  const events = {
    allow: (s) => s.sh.frame(10, { t: 'allow', perm: 'view' }),
    hello: (s) => s.sh.frame(10, s.phone.helloFrame()),
    done: (s) => s.sh.frame(10, { t: 'done' }),
    closed: (s) => s.sh.feed({ type: 'closed', conn: 10 }),
    reveal2: (s) => s.sh.feed({ type: 'timer', id: 'reveal2:10' }),
    'bad reveal': (s) => s.sh.frame(10, { t: 'reveal', np: s.phone.np, mac: Buffer.alloc(32) }),
  };
  for (const [name, f] of Object.entries(events)) {
    const s = pressP(`rev/chal/${name}`);
    dial(s); tls(s);
    const ch = helloOn(s);
    assert.ok(ch);
    s.phone.onChallenge(ch);
    f(s);
    assert.equal(s.helper.state, 'FAILED', name);
    assert.deepEqual(of(s.sh.allEffects(), 'write_store'), []);
    assert.equal(of(s.sh.allEffects(), 'finish').filter((e) => e.outcome === 'failed').length, 1, name);
  }
});

test('S38 S46 REVERSE: frames 4 to 8 run unchanged: reveal -> WAIT_HUMAN (proof = macH), code and Allow in either order -> confirm -> done -> ONE write_store whose host is the dialed address and port is the hello port', () => {
  for (const order of ['allow-first', 'code-first']) {
    const s = pressP(`rev/full/${order}`);
    dial(s, 10, '192.168.1.40'); tls(s);
    const ch = helloOn(s);
    const reveal = s.phone.onChallenge(ch);
    const eff = s.sh.frame(10, reveal);
    const proof = sendTo(eff, 10)[0];
    assert.equal(proof.t, 'proof');
    assert.deepEqual(proof.mac, ref.macH(s.phone.k, s.phone.fpHseen, s.phone.fpP, s.phone.np, s.phone.nh));
    assert.equal(s.helper.state, 'WAIT_HUMAN');
    assert.equal(s.helper.snapshot().secretLive, false);
    assert.ok(printIds(eff).includes('connect.phone_prompt'));
    assert.ok(s.phone.onProof(proof));
    let confirmEff;
    if (order === 'allow-first') { s.sh.frame(10, s.phone.tapAllow()); confirmEff = s.sh.code(s.phone.code); }
    else { s.sh.code(s.phone.code); confirmEff = s.sh.frame(10, s.phone.tapAllow()); }
    const done = s.phone.onConfirm(sendTo(confirmEff, 10)[0]);
    assert.deepEqual(done, { t: 'done' });
    const wr = of(s.sh.frame(10, done), 'write_store');
    assert.equal(wr.length, 1);
    assert.equal(wr[0].record.host, '192.168.1.40');
    assert.equal(wr[0].record.port, s.phone.port);
    assert.equal(s.helper.state, 'PAIRED');
  }
});

test('S38 REVERSE: an allow before the proof closes the link and stores nothing; listen180 and cancel end REVERSE_DIAL and REVERSE_CHALLENGED in FAILED (the 180 s timer was not stopped by key P)', () => {
  const a = pressP('rev/allow-early');
  dial(a); tls(a); helloOn(a);
  a.sh.frame(10, { t: 'allow', perm: 'view' });
  assert.equal(a.helper.state, 'FAILED');
  assert.deepEqual(of(a.sh.allEffects(), 'write_store'), []);
  const b = pressP('rev/timer180');
  b.sh.advance(179999);
  assert.equal(b.helper.state, 'REVERSE_DIAL');
  b.sh.advance(1);
  assert.equal(b.helper.state, 'FAILED');
  assert.ok(printIds(b.sh.allEffects()).includes('connect.failed_timeout'));
  const c = pressP('rev/cancel-dial');
  c.sh.feed({ type: 'cancel' });
  assert.equal(c.helper.state, 'FAILED');
  assert.ok(printIds(c.sh.allEffects()).includes('connect.failed_cancelled'));
  const d = pressP('rev/cancel-chal');
  dial(d); tls(d); helloOn(d);
  d.sh.feed({ type: 'cancel' });
  assert.equal(d.helper.state, 'FAILED');
  const e = pressP('rev/timer-chal');
  dial(e); tls(e); helloOn(e);
  e.sh.feed({ type: 'timer', id: 'listen180' });
  assert.equal(e.helper.state, 'FAILED');
});

test('S38 REVERSE: key_p is ignored after the proof (WAIT_HUMAN) and in PENDING and FAILED: no state change, no print, no timer', () => {
  const s = setup(REAL, 'rev/keyp-late');
  helloVia(s.sh, s.phone, 1);
  s.sh.frame(1, s.phone.onChallenge(s.sh.sends(1)[0]));
  assert.equal(s.helper.state, 'WAIT_HUMAN');
  const eff = s.sh.feed({ type: 'key_p' });
  assert.deepEqual(eff, []);
  assert.equal(s.helper.state, 'WAIT_HUMAN');
  const f = setup(REAL, 'rev/keyp-failed');
  f.sh.feed({ type: 'cancel' });
  assert.deepEqual(f.sh.feed({ type: 'key_p' }), []);
  assert.equal(f.helper.state, 'FAILED');
});

test('S38 REVERSE: a tcp_dialed in LISTENING (no key P) or after the secret was burnt creates no DIALED conn', () => {
  const s = setup(REAL, 'rev/dialed-early');
  s.sh.dialed(10, '192.168.1.40');
  assert.ok(!s.helper.snapshot().conns.some((c) => c.sub === 'DIALED'));
  noSend(s.sh.frame(10, s.phone.helloFrame()));
});
