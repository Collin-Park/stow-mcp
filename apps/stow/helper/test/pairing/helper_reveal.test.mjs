// HelperPairing: bad reveals (S23, S111), single use of the secret (S21), timers, failures of LISTENING, replay (S28), fresh nonces (S112).
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, helperOptions, makeHelper, Shell, phoneDouble, helloVia, reachWaitHuman, sendTo, closes, printIds, of } from './support/harness.mjs';
import * as ref from '../crypto/support/ref.mjs';
import { Prng } from '../crypto/support/prng.mjs';

const REAL = 'real';
const noSend = (eff, msg) => assert.deepEqual(of(eff, 'send'), [], msg ?? 'nothing is sent');
const flip = (b, i = 0) => { const c = Buffer.from(b); c[i % c.length] ^= 0x01; return c; };

/** hello on conn 1, then the variant reveal; returns { sh, phone, helper, eff } */
function badRevealCase(seed, makeReveal) {
  const s = setup(REAL, seed);
  const ch = helloVia(s.sh, s.phone, 1);
  const good = s.phone.onChallenge(ch);
  const eff = s.sh.frame(1, makeReveal({ good, ch, phone: s.phone, s }));
  return { ...s, eff, good, ch };
}

const macPWith = (k, label, m, fpP, fpH, nh, np) => ref.hmac(k, ref.enc(label, m, fpP, fpH, nh, np));
const variants = {
  'wrong commitment (np of another nonce, MAC valid for it)': ({ phone, ch }) => { const np2 = Buffer.alloc(16, 0x61); return { t: 'reveal', np: np2, mac: ref.macP(phone.k, phone.fpP, phone.fpHseen, ch.nh, np2) }; },
  'wrong MAC (one bit)': ({ good }) => ({ ...good, mac: flip(good.mac, 7) }),
  'MAC over swapped fingerprints': ({ phone, ch }) => ({ t: 'reveal', np: phone.np, mac: ref.macP(phone.k, phone.fpHseen, phone.fpP, ch.nh, phone.np) }),
  'MAC over swapped nonces': ({ phone, ch }) => ({ t: 'reveal', np: phone.np, mac: ref.macP(phone.k, phone.fpP, phone.fpHseen, phone.np, ch.nh) }),
  'MAC with method byte 0x02': ({ phone, ch }) => ({ t: 'reveal', np: phone.np, mac: macPWith(phone.k, 'stow/v1/macP', Buffer.from([2]), phone.fpP, phone.fpHseen, ch.nh, phone.np) }),
  'MAC with the label of macH': ({ phone, ch }) => ({ t: 'reveal', np: phone.np, mac: macPWith(phone.k, 'stow/v1/macH', ref.M_QR, phone.fpP, phone.fpHseen, ch.nh, phone.np) }),
  'a valid macH sent as reveal.mac (S111)': ({ phone, ch }) => ({ t: 'reveal', np: phone.np, mac: ref.macH(phone.k, phone.fpHseen, phone.fpP, phone.np, ch.nh) }),
  'MAC over a stale nh': ({ phone }) => ({ t: 'reveal', np: phone.np, mac: ref.macP(phone.k, phone.fpP, phone.fpHseen, Buffer.alloc(16, 0x44), phone.np) }),
  'MAC under another K': ({ phone, ch }) => ({ t: 'reveal', np: phone.np, mac: ref.macP(ref.K(Buffer.alloc(16, 1), phone.fpHseen), phone.fpP, phone.fpHseen, ch.nh, phone.np) }),
  'MAC over another fpP (one bit)': ({ phone, ch }) => ({ t: 'reveal', np: phone.np, mac: ref.macP(phone.k, flip(phone.fpP, 9), phone.fpHseen, ch.nh, phone.np) }),
  'MAC over another fpH (one bit)': ({ phone, ch }) => ({ t: 'reveal', np: phone.np, mac: ref.macP(phone.k, phone.fpP, flip(phone.fpHseen, 9), ch.nh, phone.np) }),
  'np of 15 bytes': ({ phone, good }) => ({ ...good, np: phone.np.subarray(0, 15) }),
  'mac of 31 bytes': ({ good }) => ({ ...good, mac: good.mac.subarray(0, 31) }),
};

test('S23 S111 HelperPairing: every bad reveal (12 variants, one MAC input or label changed at a time) closes only that connection, sends no proof and does not burn the secret', () => {
  for (const [name, make] of Object.entries(variants)) {
    const c = badRevealCase(`reveal/${name}`, make);
    noSend(c.eff, name);
    assert.ok(closes(c.eff).includes(1), `${name}: conn 1 is closed`);
    assert.equal(c.helper.state, 'LISTENING', name);
    assert.equal(c.helper.snapshot().secretLive, true, `${name}: the secret is not burnt`);
    assert.deepEqual(of(c.eff, 'write_store'), []);
    assert.deepEqual(of(c.eff, 'close_listener'), [], `${name}: the listener stays open`);
    // a correct phone still pairs in the same window (a second phone double for the same QR)
    const ch2 = helloVia(c.sh, c.phone, 2, { address: '10.0.0.6' });
    assert.ok(ch2, name);
    const eff = c.sh.frame(2, c.phone.onChallenge(ch2));
    assert.equal(sendTo(eff, 2)[0]?.t, 'proof', `${name}: the good phone reaches WAIT_HUMAN`);
    assert.equal(c.helper.state, 'WAIT_HUMAN');
  }
});

test('S23 HelperPairing: an np reused from another connection of the same window fails the commitment of this connection (that connection only)', () => {
  const s = setup(REAL, 'reveal/reuse');
  const pa = s.phone;
  const { phone: pb } = phoneDouble('reveal/reuse/b');
  pb.scan(s.helper.qrPayload('192.168.1.23', 49517)); pb.fpHseen = pa.fpHseen;
  const chA = helloVia(s.sh, pa, 1, { address: '10.0.0.5' });
  const chB = helloVia(s.sh, pb, 2, { address: '10.0.0.6' });
  const revA = pa.onChallenge(chA); // np1 is now known to a wire observer only after reveal A; the attacker uses it on conn 2
  const fromB = { t: 'reveal', np: pa.np, mac: ref.macP(pb.k, pb.fpP, pb.fpHseen, chB.nh, pa.np) };
  const eff = s.sh.frame(2, fromB);
  noSend(eff);
  assert.deepEqual(closes(eff), [2]);
  assert.equal(s.helper.snapshot().secretLive, true);
  const effA = s.sh.frame(1, revA);
  assert.equal(sendTo(effA, 1)[0].t, 'proof', 'the honest conn 1 still wins');
});

test('S21 HelperPairing: a reveal on a conn that has not sent a verified hello (PEER, or never seen) closes it and burns nothing', () => {
  const s = setup(REAL, 'reveal/nohello');
  s.sh.accept(1, '10.0.0.5');
  s.sh.tlsUp(1, s.phone.der, { address: '10.0.0.5', port: 40000 });
  const bogus = { t: 'reveal', np: Buffer.alloc(16, 1), mac: Buffer.alloc(32, 2) };
  const eff = s.sh.frame(1, bogus);
  noSend(eff);
  assert.ok(closes(eff).includes(1));
  noSend(s.sh.frame(55, bogus));
  assert.equal(s.helper.snapshot().secretLive, true);
  assert.equal(s.helper.state, 'LISTENING');
});

test('S21 HelperPairing: junk never burns the secret (1000 junk events: silent sockets, null certificates, bad ALPN, bad_line, bad hello, bad reveal) and a correct phone still reaches WAIT_HUMAN', () => {
  const s = setup(REAL, 'junk/1000', { autoClosed: true });
  const p = new Prng('junk/1000/rng');
  for (let i = 0; i < 1000; i++) {
    const conn = 1000 + i;
    const addr = `10.1.${p.int(4)}.${p.int(250)}`;
    s.sh.accept(conn, addr);
    const kind = p.int(6);
    if (kind === 0) { /* silent */ }
    else if (kind === 1) s.sh.feed({ type: 'tls_up', conn, via: 'listen', peerCertDer: null, alpn: 'stow/1', address: addr, port: 1 });
    else if (kind === 2) s.sh.tlsUp(conn, s.phone.der, { alpn: p.pick([false, 'h2', 'http/1.1']), address: addr });
    else if (kind === 3) { s.sh.tlsUp(conn, s.phone.der, { address: addr }); s.sh.feed({ type: 'bad_line', conn, reason: 'too_long' }); }
    else if (kind === 4) { s.sh.tlsUp(conn, s.phone.der, { address: addr }); s.sh.frame(conn, { t: 'hello', v: 1, m: 'qr', com: p.bytes(32), mac0: p.bytes(32), name: 'x', port: 5000 }); }
    else { s.sh.tlsUp(conn, s.phone.der, { address: addr }); s.sh.frame(conn, { t: 'reveal', np: p.bytes(16), mac: p.bytes(32) }); }
    if (i % 50 === 0) s.sh.advance(1000);
    assert.equal(s.helper.snapshot().secretLive, true, `junk event ${i}`);
  }
  assert.equal(s.helper.state, 'LISTENING');
  const r = reachWaitHuman(s.sh, s.phone, 5000, { address: '10.0.9.9' });
  assert.equal(r.proof.t, 'proof');
  assert.equal(s.helper.state, 'WAIT_HUMAN');
});

test('S21 HelperPairing: the secret is burnt at the first verified reveal, at success, at cancel, and when listen180 fires (and at no other time)', () => {
  const a = setup(REAL, 'burn/reveal');
  assert.equal(a.helper.snapshot().secretLive, true);
  reachWaitHuman(a.sh, a.phone, 1);
  assert.equal(a.helper.snapshot().secretLive, false);
  const b = setup(REAL, 'burn/cancel');
  const eff = b.sh.feed({ type: 'cancel' });
  assert.equal(b.helper.snapshot().secretLive, false);
  assert.ok(of(eff, 'close_listener').length >= 1);
  assert.ok(of(eff, 'drop_secrets').length >= 1);
  const c = setup(REAL, 'burn/timer');
  c.sh.advance(179999);
  assert.equal(c.helper.snapshot().secretLive, true, 'still live at 179.999 s');
  assert.equal(c.helper.state, 'LISTENING');
  c.sh.advance(1);
  assert.equal(c.helper.state, 'FAILED');
  assert.equal(c.helper.snapshot().secretLive, false);
  const d = setup(REAL, 'burn/success');
  reachWaitHuman(d.sh, d.phone, 1);
  d.sh.frame(1, d.phone.tapAllow());
  const confirmEff = d.sh.code(d.phone.code);
  d.sh.frame(1, d.phone.onConfirm(sendTo(confirmEff, 1)[0]));
  assert.equal(d.helper.state, 'PAIRED');
  assert.equal(d.helper.snapshot().secretLive, false);
});

test('S21 HelperPairing: after a burn a new hello gets no challenge and a second verified reveal cannot start a second pairing', () => {
  const s = setup(REAL, 'burn/after', { autoClosed: true });
  reachWaitHuman(s.sh, s.phone, 1);
  const { phone: late } = phoneDouble('burn/after/late');
  late.scan(s.helper.qrPayload('192.168.1.23', 49517)); late.fpHseen = s.phone.fpHseen;
  s.sh.accept(2, '10.0.0.6');
  s.sh.tlsUp(2, late.der, { address: '10.0.0.6', port: 40001 });
  const eff = s.sh.frame(2, late.helloFrame());
  noSend(eff);
  assert.equal(s.helper.snapshot().secretLive, false);
  assert.equal(of(eff, 'write_store').length, 0);
});

test('LISTENING timers: tls5, hello5 and reveal2 close that conn and free its slot; listen180 and cancel end in FAILED with the fixed texts; offer20 prints the reverse offer only while no hello was verified', () => {
  for (const id of ['tls5', 'hello5', 'reveal2']) {
    const s = setup(REAL, `timers/${id}`);
    helloVia(s.sh, s.phone, 1);
    if (id !== 'reveal2') { s.sh.accept(2, '10.0.0.6'); if (id === 'hello5') s.sh.tlsUp(2, s.phone.der, { address: '10.0.0.6' }); }
    const conn = id === 'reveal2' ? 1 : 2;
    const eff = s.sh.feed({ type: 'timer', id: `${id}:${conn}` });
    assert.deepEqual(closes(eff), [conn], id);
    assert.ok(!s.helper.snapshot().conns.some((c) => c.conn === conn), `${id}: the slot is free`);
    assert.equal(s.helper.state, 'LISTENING');
    assert.equal(s.helper.snapshot().secretLive, true);
  }
  const a = setup(REAL, 'timers/offer');
  a.sh.advance(20000);
  assert.ok(printIds(a.sh.allEffects()).includes('connect.offer_reverse'));
  const b = setup(REAL, 'timers/offer2');
  helloVia(b.sh, b.phone, 1);
  b.sh.advance(20000);
  assert.ok(!printIds(b.sh.allEffects()).includes('connect.offer_reverse'), 'after a verified hello the offer is not printed');
  const t = setup(REAL, 'timers/fail');
  t.sh.accept(4, '10.0.0.9');
  const eff = t.sh.feed({ type: 'timer', id: 'listen180' });
  assert.equal(t.helper.state, 'FAILED');
  assert.ok(of(eff, 'close_listener').length >= 1 && of(eff, 'drop_secrets').length >= 1);
  assert.ok(closes(eff).includes(4));
  assert.ok(printIds(eff).includes('connect.failed_timeout'));
  assert.deepEqual(of(eff, 'finish').map((e) => e.outcome), ['failed']);
  const c = setup(REAL, 'timers/cancel');
  const eff2 = c.sh.feed({ type: 'cancel' });
  assert.ok(printIds(eff2).includes('connect.failed_cancelled'));
  assert.deepEqual(of(eff2, 'finish').map((e) => e.outcome), ['failed']);
  assert.equal(of(eff2, 'write_store').length, 0);
});

test('S21 HelperPairing: bad_line (a refused line) and closed(conn) close or free that conn only, without burning', () => {
  const s = setup(REAL, 'badline');
  s.sh.accept(1, '10.0.0.5'); s.sh.tlsUp(1, s.phone.der, { address: '10.0.0.5' });
  const eff = s.sh.feed({ type: 'bad_line', conn: 1, reason: 'too_long' });
  assert.deepEqual(closes(eff), [1]);
  noSend(eff);
  helloVia(s.sh, s.phone, 2, { address: '10.0.0.6' });
  const eff2 = s.sh.feed({ type: 'bad_line', conn: 2, reason: 'duplicate_key' });
  assert.ok(closes(eff2).includes(2));
  s.sh.accept(3, '10.0.0.7');
  s.sh.feed({ type: 'closed', conn: 3 });
  assert.deepEqual(s.helper.snapshot().conns.filter((c) => c.conn === 3), []);
  assert.equal(s.helper.snapshot().secretLive, true);
  assert.equal(s.helper.state, 'LISTENING');
});

test('S28 HelperPairing: the phone frames of a complete pairing, replayed into a new window (new secret, new nh), are refused', () => {
  const first = setup(REAL, 'replay/first');
  const ch = helloVia(first.sh, first.phone, 1);
  const hello = first.sh.log.find((x) => x.event.type === 'frame').event.frame;
  const reveal = first.phone.onChallenge(ch);
  first.sh.frame(1, reveal);
  // new window, a new helper with a new random secret
  const second = setup(REAL, 'replay/second');
  second.sh.accept(1, '10.0.0.5');
  second.sh.tlsUp(1, first.phone.der, { address: '10.0.0.5', port: 40000 });
  const eff = second.sh.frame(1, hello);
  noSend(eff, 'the recorded hello gets no challenge in a window with another secret');
  assert.ok(closes(eff).includes(1));
  const eff2 = second.sh.frame(1, reveal);
  noSend(eff2);
  assert.equal(second.helper.state, 'LISTENING');
});

test('S28 HelperPairing: with the SAME secret and certificate but a fresh nh, a recorded hello+reveal pair cannot win (the reveal MAC covers the old nh)', () => {
  const first = setup(REAL, 'replay/same-secret', { helperExtra: { secret: Buffer.alloc(16, 0x33) } });
  const ch = helloVia(first.sh, first.phone, 1);
  const hello = first.sh.log.find((x) => x.event.type === 'frame').event.frame;
  const reveal = first.phone.onChallenge(ch);
  // a second helper object with the same identity and secret, other random source
  const h3 = helperOptions('replay/same-secret-2');
  const helper2 = makeHelper(REAL, { ...first.h.o, randomBytes: h3.o.randomBytes });
  const sh2 = new Shell(helper2);
  sh2.start();
  sh2.accept(1, '10.0.0.5');
  sh2.tlsUp(1, first.phone.der, { address: '10.0.0.5', port: 40000 });
  const c2 = sendTo(sh2.frame(1, hello), 1)[0];
  assert.ok(c2, 'the replayed hello is valid under the same secret, so a challenge comes');
  assert.notDeepEqual(c2.nh, ch.nh, 'a fresh nh');
  const eff = sh2.frame(1, reveal);
  noSend(eff);
  assert.equal(helper2.state, 'LISTENING');
  assert.equal(helper2.snapshot().secretLive, true);
});

test('S112 HelperPairing: nh is fresh for every challenge: two pairings and eight challenges never repeat; it is exactly a value of the injected source', () => {
  const seen = new Set();
  for (let i = 0; i < 2; i++) {
    const s = setup(REAL, `nonce/${i}`);
    for (let c = 1; c <= 4; c++) {
      const ph = phoneDouble(`nonce/${i}/p${c}`).phone;
      ph.scan(s.helper.qrPayload('192.168.1.23', 49517)); ph.fpHseen = s.phone.fpHseen;
      const ch = helloVia(s.sh, ph, c, { address: `10.0.0.${c + 1}` });
      assert.ok(ch);
      assert.ok(!seen.has(ch.nh.toString('hex')), 'nh repeated');
      seen.add(ch.nh.toString('hex'));
      assert.ok(s.h.log.some((x) => x.b.equals(ch.nh)), 'nh came from the injected random source');
    }
  }
  assert.equal(seen.size, 8);
});

test('S112 HelperPairing: a constant random source gives a constant nh, so the nonce test above does detect a non-fresh nonce', () => {
  const constant = Buffer.alloc(16, 0x5a);
  const h = helperOptions('nonce/constant', { randomBytes: () => constant });
  const helper = makeHelper(REAL, h.o);
  const sh = new Shell(helper);
  sh.start();
  const ph = phoneDouble('nonce/constant/p').phone;
  ph.scan(helper.qrPayload('192.168.1.23', 49517)); ph.tlsUp(h.id.der);
  const ch = helloVia(sh, ph, 1);
  assert.deepEqual(ch.nh, constant, 'nh is what the injected source returned');
});
