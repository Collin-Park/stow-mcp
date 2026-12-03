// HelperPairing: rows of the helper table of spec 2.8 / api 7.1 for LISTENING, the reveal, secrets and records.
// Rules: S8 S21 S23 S28 S30 S109 S110 S111 S112 (helper half). The phone is the independent double of support/phone.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, helperOptions, makeHelper, Shell, phoneDouble, helloVia, reachWaitHuman, sendTo, closes, printIds, of } from './support/harness.mjs';
import * as ref from '../crypto/support/ref.mjs';
import { Prng } from '../crypto/support/prng.mjs';
import { ScriptedPhone } from './support/phone.mjs';
import { refIdentity } from '../crypto/support/der.mjs';

const REAL = 'real';
const noSend = (eff, msg) => assert.deepEqual(of(eff, 'send'), [], msg ?? 'nothing is sent');
const flip = (b, i = 0) => { const c = Buffer.from(b); c[i % c.length] ^= 0x01; return c; };

// ---------------------------------------------------------------- construction, QR payload, randomness (S8, S110)
test('S8 HelperPairing: the secret is randomBytes(16) when none is given, drawn once, and the QR payload carries it with fpH = SHA-256 of the certificate', () => {
  const h = helperOptions('rows/qr');
  const helper = makeHelper(REAL, h.o);
  assert.deepEqual(h.log.map((x) => x.n), [16], 'exactly one draw of 16 bytes at construction');
  const s = h.log[0].b;
  const fpH = ref.fp(h.id.der);
  assert.equal(helper.qrPayload('192.168.1.23', 49517), ref.qrPayload(fpH, s, '192.168.1.23', 49517));
  assert.equal(helper.qrPayload('10.0.0.1', 1024), ref.qrPayload(fpH, s, '10.0.0.1', 1024));
});

test('S8 HelperPairing: a given secret is used as is and nothing is drawn until a challenge needs nh (16 bytes)', () => {
  const h = helperOptions('rows/qr2', { secret: Buffer.alloc(16, 0x33) });
  const helper = makeHelper(REAL, h.o);
  assert.equal(h.log.length, 0);
  assert.equal(helper.qrPayload('192.168.1.23', 49517), ref.qrPayload(ref.fp(h.id.der), Buffer.alloc(16, 0x33), '192.168.1.23', 49517));
  const sh = new Shell(helper);
  sh.start();
  const { phone } = phoneDouble('rows/qr2/phone');
  phone.scan(helper.qrPayload('192.168.1.23', 49517));
  phone.tlsUp(h.id.der);
  const ch = helloVia(sh, phone, 1);
  assert.ok(ch);
  assert.deepEqual(h.log.map((x) => x.n), [16], 'nh is one draw of 16 bytes');
  assert.deepEqual(ch.nh, h.log[0].b, 'nh is the value the injected source returned');
});

test('S110 HelperPairing: the QR text is only returned by qrPayload; no effect of a whole pairing carries the secret, K, the code, np or nh in a print', () => {
  const { sh, phone, helper } = setup(REAL, 'rows/s110');
  const payload = helper.qrPayload('192.168.1.23', 49517);
  const { s, fpH } = (() => { const m = payload.split('|'); return { fpH: Buffer.from(m[1], 'base64url'), s: Buffer.from(m[2], 'base64url') }; })();
  reachWaitHuman(sh, phone, 1);
  sh.frame(1, phone.tapAllow());
  const confirmEff = sh.code(phone.code);
  sh.frame(1, phone.onConfirm(sendTo(confirmEff, 1)[0]));
  sh.feed({ type: 'store_done', ok: true });
  sh.feed({ type: 'link_test', ok: true });
  const k = ref.K(s, fpH);
  const np = phone.np, nh = phone.nh;
  const forms = (b) => [b.toString('hex'), b.toString('base64url'), b.toString('base64'), b.toString('latin1')];
  const secretsEverywhere = [...forms(s), ...forms(k)];
  const notPrinted = [...forms(np), ...forms(nh), phone.code];
  const walk = (v, f) => { if (typeof v === 'string') f(v); else if (Buffer.isBuffer(v) || v instanceof Uint8Array) f(Buffer.from(v)); else if (v && typeof v === 'object') for (const x of Object.values(v)) walk(x, f); };
  const hit = (v, needle) => (Buffer.isBuffer(v) ? v.includes(Buffer.from(needle, 'latin1')) || v.equals(Buffer.from(needle, 'hex')) : v.includes(needle));
  for (const { effect } of sh.log) {
    const kind = effect.type;
    walk(effect, (v) => {
      for (const n of secretsEverywhere) if (n.length >= 16) assert.ok(!hit(v, n), `${kind} effect leaks a secret form`);
    });
    if (kind === 'print' || kind === 'write_store' || kind === 'link_test') {
      walk(effect, (v) => {
        for (const n of notPrinted) {
          if (n.length >= 16) assert.ok(!hit(v, n), `${kind} effect leaks np or nh`);
        }
        if (typeof v === 'string') assert.doesNotMatch(v, new RegExp(`(?<![0-9A-Za-z+/_-])${phone.code}(?![0-9A-Za-z+/_-])`), `${kind} effect holds the code`);
      });
    }
  }
  for (const e of sh.effects('print')) assert.doesNotMatch(JSON.stringify(e), /STOW1/);
});

test('S110 HelperPairing: before `done` no effect holds the private key; `write_store` and `link_test` carry it only after `done`', () => {
  const { sh, phone, h } = setup(REAL, 'rows/s110b');
  reachWaitHuman(sh, phone, 1);
  sh.frame(1, phone.tapAllow());
  const confirmEff = sh.code(phone.code);
  const keyBody = h.id.keyPem.replace(/-----[A-Z ]+-----|\s+/g, '');
  const holdsKey = (e) => JSON.stringify(e).includes(keyBody.slice(0, 40)) || JSON.stringify(e).includes('BEGIN PRIVATE KEY');
  assert.deepEqual(sh.allEffects().filter(holdsKey), [], 'no key in any effect before done');
  const after = sh.frame(1, phone.onConfirm(sendTo(confirmEff, 1)[0]));
  assert.equal(of(after, 'write_store').length, 1);
  assert.ok(holdsKey(of(after, 'write_store')[0]));
});

// ---------------------------------------------------------------- LISTENING rows
test('(new) start -> LISTENING: timers listen180 (180000 ms) and offer20 (20000 ms) start; the secret is live and no connection exists', () => {
  const h = helperOptions('rows/start');
  const helper = makeHelper(REAL, h.o);
  const eff = helper.handle({ type: 'start' });
  assert.deepEqual(eff.filter((e) => e.type === 'timer_start').map((e) => [e.id, e.ms]).sort(), [['listen180', 180000], ['offer20', 20000]]);
  assert.equal(helper.state, 'LISTENING');
  assert.deepEqual(helper.snapshot(), { state: 'LISTENING', secretLive: true, conns: [], wrongCodes: 0, attemptsLeft: 3, codeOk: false, allowSeen: false });
  assert.deepEqual(of(eff, 'send'), []);
});

test('LISTENING tcp_accept: a PEER is created and the 5 s TLS timer tls5:<conn> starts; nothing is sent or closed', () => {
  const { sh, helper } = setup(REAL, 'rows/accept');
  const eff = sh.accept(7, '10.0.0.9');
  assert.deepEqual(eff, [{ type: 'timer_start', id: 'tls5:7', ms: 5000 }]);
  assert.deepEqual(helper.snapshot().conns, [{ conn: 7, sub: 'PEER' }]);
});

test('LISTENING tls_up(listen) with a certificate and ALPN stow/1: tls5 is cancelled and hello5:<conn> (5 s) starts', () => {
  const { sh, phone } = setup(REAL, 'rows/tlsup');
  sh.accept(3, '10.0.0.9');
  const eff = sh.tlsUp(3, phone.der, { address: '10.0.0.9', port: 41000 });
  assert.ok(eff.some((e) => e.type === 'timer_start' && e.id === 'hello5:3' && e.ms === 5000));
  assert.ok(eff.some((e) => e.type === 'timer_cancel' && e.id === 'tls5:3'));
  noSend(eff);
  assert.deepEqual(closes(eff), []);
});

test('S9 LISTENING tls_up: a null certificate, or an ALPN other than stow/1 (false, h2, http/1.1, STOW/1, empty), closes the connection and gets no challenge', () => {
  const bad = [{ alpn: false }, { alpn: 'h2' }, { alpn: 'http/1.1' }, { alpn: 'STOW/1' }, { alpn: '' }, { alpn: 'stow/2' }];
  for (const [i, b] of bad.entries()) {
    const { sh, phone, helper } = setup(REAL, `rows/alpn${i}`);
    sh.accept(1, '10.0.0.5');
    const eff = sh.tlsUp(1, phone.der, b);
    assert.deepEqual(closes(eff), [1], `ALPN ${JSON.stringify(b.alpn)}`);
    const hello = sh.frame(1, phone.helloFrame());
    noSend(hello, `a hello after a refused ALPN ${JSON.stringify(b.alpn)}`);
    assert.equal(helper.snapshot().secretLive, true);
  }
  const { sh, phone } = setup(REAL, 'rows/nocert');
  sh.accept(1, '10.0.0.5');
  assert.deepEqual(closes(sh.feed({ type: 'tls_up', conn: 1, via: 'listen', peerCertDer: null, alpn: 'stow/1', address: '10.0.0.5', port: 4000 })), [1], 'no client certificate');
  noSend(sh.frame(1, phone.helloFrame()));
});

test('LISTENING frame hello ok: hello5 cancelled, exactly one send (challenge v=1, 16-byte nh, the host label), reveal2:<conn> 2000 ms, the conn is CHALLENGED', () => {
  const { sh, phone, helper } = setup(REAL, 'rows/hello');
  sh.accept(1, '10.0.0.5');
  sh.tlsUp(1, phone.der, { address: '10.0.0.5', port: 40000 });
  const eff = sh.frame(1, phone.helloFrame());
  const sends = of(eff, 'send');
  assert.equal(sends.length, 1);
  assert.equal(sends[0].conn, 1);
  const f = sends[0].frame;
  assert.equal(f.t, 'challenge');
  assert.equal(f.v, 1);
  assert.equal(f.nh.length, 16);
  assert.equal(f.name, 'Test-Mac');
  assert.ok(eff.some((e) => e.type === 'timer_cancel' && e.id === 'hello5:1'));
  assert.ok(eff.some((e) => e.type === 'timer_start' && e.id === 'reveal2:1' && e.ms === 2000));
  assert.deepEqual(helper.snapshot().conns, [{ conn: 1, sub: 'CHALLENGED' }]);
  assert.equal(helper.state, 'LISTENING');
  assert.equal(helper.snapshot().secretLive, true);
});

// ---------------------------------------------------------------- bad hello (S23, S30, S109, S111)
function badHelloVariants(phone, k0) {
  const good = phone.helloFrame();
  const fpP = phone.fpP, fpH = phone.qr.fpH, K = phone.k;
  const com2 = ref.commit(Buffer.alloc(16, 0xa5));
  return {
    'wrong mac0 (one bit)': { ...good, mac0: flip(good.mac0, 5) },
    'mac0 over another fpP': { ...good, mac0: ref.mac0(K, flip(fpP, 3), good.com) },
    'mac0 over another com': { ...good, mac0: ref.mac0(K, fpP, com2) },
    'mac0 under another K': { ...good, mac0: ref.mac0(ref.K(Buffer.alloc(16, 9), fpH), fpP, good.com) },
    'mac0 with swapped arguments': { ...good, mac0: ref.mac0(K, good.com, fpP) },
    'mac0 with another method byte': { ...good, mac0: ref.hmac(K, ref.enc('stow/v1/hello', Buffer.from([2]), fpP, good.com)) },
    'mac0 with another label': { ...good, mac0: ref.hmac(K, ref.enc('stow/v1/macP', ref.M_QR, fpP, good.com)) },
    'v = 2': { ...good, v: 2 }, 'v = 0': { ...good, v: 0 }, 'v is a string': { ...good, v: '1' },
    'm = xx': { ...good, m: 'xx' }, 'm = QR': { ...good, m: 'QR' }, 'm is the number 1': { ...good, m: 1 }, 'm absent': { ...good, m: undefined },
    'com 31 bytes': { ...good, com: good.com.subarray(0, 31) }, 'mac0 absent': { ...good, mac0: undefined },
    'mac0 is a string': { ...good, mac0: good.mac0.toString('hex') },
  };
}

test('S23 S30 HelperPairing: a hello with a bad v, m, com or mac0 (17 variants) closes THAT connection, sends nothing at all and does not burn the secret', () => {
  const base = setup(REAL, 'rows/badhello');
  const variants = badHelloVariants(base.phone);
  let n = 0;
  for (const [name, frame] of Object.entries(variants)) {
    const { sh, phone, helper } = setup(REAL, `rows/badhello/${n++}`);
    const f = badHelloVariants(phone)[name];
    sh.accept(1, '10.0.0.5');
    sh.tlsUp(1, phone.der, { address: '10.0.0.5', port: 40000 });
    const eff = sh.frame(1, f);
    noSend(eff, name);
    assert.ok(closes(eff).includes(1), `${name}: the connection is closed`);
    assert.equal(helper.snapshot().secretLive, true, name);
    assert.equal(helper.state, 'LISTENING', name);
    assert.deepEqual(of(eff, 'write_store'), []);
    // the same secret still serves the right phone in the same window
    const ch = helloVia(sh, phone, 2, { address: '10.0.0.6' });
    assert.ok(ch, `${name}: a good phone still gets its challenge`);
  }
  assert.equal(n, Object.keys(variants).length);
  assert.ok(n >= 17);
});

test('S23 HelperPairing: a hello that comes before the TLS handshake finished, on an unknown conn, or twice on one conn, gets no challenge (the second one gets none either)', () => {
  const { sh, phone } = setup(REAL, 'rows/hello-order');
  sh.accept(1, '10.0.0.5');
  noSend(sh.frame(1, phone.helloFrame()), 'hello before tls_up');
  noSend(sh.frame(99, phone.helloFrame()), 'hello on a conn the machine never saw');
  const s2 = setup(REAL, 'rows/hello-twice');
  s2.sh.accept(1, '10.0.0.5');
  s2.sh.tlsUp(1, s2.phone.der, { address: '10.0.0.5', port: 40000 });
  const hello = s2.phone.helloFrame();
  assert.equal(of(s2.sh.frame(1, hello), 'send').length, 1);
  noSend(s2.sh.frame(1, hello), 'the same hello again on the same conn');
});

test('S109 HelperPairing: the fingerprint of every MAC is the one the TLS socket showed; extra keys in frames are ignored (a wrong fpP or fpH key changes nothing)', () => {
  const { sh, phone } = setup(REAL, 'rows/s109');
  sh.accept(1, '10.0.0.5');
  sh.tlsUp(1, phone.der, { address: '10.0.0.5', port: 40000 });
  const hello = { ...phone.helloFrame(), fpP: Buffer.alloc(32, 0xee), fpH: Buffer.alloc(32, 0xdd), extra: 'x' };
  const eff = sh.frame(1, hello);
  assert.equal(of(eff, 'send').length, 1, 'extra keys with wrong fingerprints do not stop a valid hello');
  const ch = sendTo(eff, 1)[0];
  const reveal = { ...phone.onChallenge(ch), fpP: Buffer.alloc(32, 0xee) };
  const eff2 = sh.frame(1, reveal);
  assert.equal(sendTo(eff2, 1)[0].t, 'proof');
});

test('S109 HelperPairing: a phone certificate seen in TLS that is not the one the MACs were made over (a relay with its own certificate) gets nothing, even when a frame field names the right fingerprint', () => {
  const real = setup(REAL, 'rows/s109b');
  const { phone: attackerPhone } = phoneDouble('rows/s109b/attacker');
  const { sh, phone } = real;
  sh.accept(1, '10.0.0.5');
  sh.tlsUp(1, attackerPhone.der, { address: '10.0.0.5', port: 40000 }); // the relay terminates TLS with its own certificate
  const hello = { ...phone.helloFrame(), fpP: phone.fpP };
  const eff = sh.frame(1, hello);
  noSend(eff);
  assert.ok(closes(eff).includes(1));
  assert.equal(real.helper.snapshot().secretLive, true);
});

// ---------------------------------------------------------------- reveal
test('LISTENING reveal ok (frames 3 and 4): the secret is burnt, every other conn is closed, the listener closes, listen180 and offer20 are cancelled, proof = macH, human300 starts, the phone prompt is printed', () => {
  const { sh, phone, helper } = setup(REAL, 'rows/reveal');
  // other connections in every stage: accepted only, TLS up, challenged
  sh.accept(2, '10.0.0.7');
  sh.accept(3, '10.0.0.8'); sh.tlsUp(3, phone.der, { address: '10.0.0.8', port: 41000 });
  helloVia(sh, phone, 1);
  const rev = phone.onChallenge(sh.sends(1)[0]);
  // a CHALLENGED conn 4 from another phone
  const p4 = phoneDouble('rows/reveal/p4').phone;
  p4.scan(helper.qrPayload('192.168.1.23', 49517)); p4.fpHseen = phone.fpHseen;
  helloVia(sh, p4, 4, { address: '10.0.0.9' });
  const eff = sh.frame(1, rev);
  assert.deepEqual([...closes(eff)].sort(), [2, 3, 4], 'every other conn is closed, the revealing conn is kept');
  assert.ok(of(eff, 'close_listener').length >= 1);
  assert.ok(eff.some((e) => e.type === 'timer_cancel' && e.id === 'listen180'));
  assert.ok(eff.some((e) => e.type === 'timer_cancel' && e.id === 'offer20'));
  assert.ok(eff.some((e) => e.type === 'timer_start' && e.id === 'human300' && e.ms === 300000));
  const sends = of(eff, 'send');
  assert.equal(sends.length, 1);
  assert.equal(sends[0].conn, 1);
  assert.equal(sends[0].frame.t, 'proof');
  const K = phone.k;
  assert.deepEqual(sends[0].frame.mac, ref.macH(K, phone.fpHseen, phone.fpP, phone.np, phone.nh));
  const prompt = of(eff, 'print').find((e) => e.id === 'connect.phone_prompt');
  assert.deepEqual(prompt.params, { name: 'Test Phone', shortId: ref.shortId(phone.fpP) });
  assert.deepEqual(of(eff, 'write_store'), []);
  assert.equal(helper.state, 'WAIT_HUMAN');
  assert.equal(helper.snapshot().secretLive, false);
});
