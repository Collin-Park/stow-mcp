// S6, API 0.2, D14: the helper compares secrets and MACs only in constant time. `ctEquals` itself is tested in crypto/bytes.test.mjs;
// this file proves that src/pairing.mjs USES it: mac0 (checked on the unauthenticated path, so a LAN timing oracle on it would be
// real), the commitment, macP and the typed code. The spy wraps crypto.timingSafeEqual (live ESM binding, as in bytes.test.mjs) and
// the test reads WHICH two values were compared, not only how many calls there were. The source scan is in crypto/source_rules.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { setup, helloVia, reachWaitHuman, sendTo } from './support/harness.mjs';
import * as ref from '../crypto/support/ref.mjs';

const REAL = 'real';

/** Run `fn` with crypto.timingSafeEqual wrapped; returns the calls ([a, b] copies) made while `fn` ran. */
function spy(fn) {
  const real = crypto.timingSafeEqual;
  const calls = [];
  crypto.timingSafeEqual = (a, b) => { calls.push([Buffer.from(a), Buffer.from(b)]); return real(a, b); };
  syncBuiltinESMExports();
  try { fn(); } finally { crypto.timingSafeEqual = real; syncBuiltinESMExports(); }
  return calls;
}
const compared = (calls, x, y) => calls.some(([a, b]) => (a.equals(x) && b.equals(y)) || (a.equals(y) && b.equals(x)));
const flip = (b, i) => { const o = Buffer.from(b); o[i] ^= 1; return o; };

test('S6 D14 HelperPairing: a hello is checked with ONE constant-time comparison of the received mac0 against the expected one, whether mac0 is right or wrong (first byte or last byte)', () => {
  for (const [label, mutate] of [['right', (m) => m], ['wrong in the first byte', (m) => flip(m, 0)], ['wrong in the last byte', (m) => flip(m, 31)]]) {
    const s = setup(REAL, `ct/hello/${label}`);
    s.sh.accept(1, '10.0.0.5'); s.sh.tlsUp(1, s.phone.der, { address: '10.0.0.5' });
    const hello = s.phone.helloFrame();
    const expected = ref.mac0(s.phone.k, s.phone.fpP, hello.com);
    assert.ok(expected.equals(hello.mac0), 'the double builds mac0 as the spec says');
    const calls = spy(() => { s.sh.frame(1, { ...hello, mac0: mutate(hello.mac0) }); });
    assert.equal(calls.length, 1, `${label}: exactly one timingSafeEqual call for the mac0 check`);
    assert.ok(compared(calls, expected, mutate(hello.mac0)), `${label}: the two values compared are the expected mac0 and the received one`);
  }
});

test('S6 HelperPairing: a reveal is checked in constant time twice: the commitment against `com` and macP against the expected macP (a wrong reveal included)', () => {
  const s = setup(REAL, 'ct/reveal');
  const challenge = helloVia(s.sh, s.phone, 1);
  const reveal = s.phone.onChallenge(challenge);
  const wantMacP = ref.macP(s.phone.k, s.phone.fpP, s.phone.fpHseen, challenge.nh, reveal.np);
  const calls = spy(() => { s.sh.frame(1, reveal); });
  assert.ok(compared(calls, ref.commit(reveal.np), s.phone.com), 'commit(np) is compared with com in constant time');
  assert.ok(compared(calls, wantMacP, reveal.mac), 'the recomputed macP is compared with the received one in constant time');
  assert.ok(calls.every(([a, b]) => a.length === b.length), 'every comparison has equal lengths (the length check comes first)');
  // wrong macP in the last byte: the comparison still happens
  const s2 = setup(REAL, 'ct/reveal2');
  const ch2 = helloVia(s2.sh, s2.phone, 1);
  const rv2 = s2.phone.onChallenge(ch2);
  const bad = { ...rv2, mac: flip(rv2.mac, 31) };
  const want2 = ref.macP(s2.phone.k, s2.phone.fpP, s2.phone.fpHseen, ch2.nh, rv2.np);
  const calls2 = spy(() => { s2.sh.frame(1, bad); });
  assert.ok(compared(calls2, want2, bad.mac), 'a wrong macP is also compared in constant time');
  // wrong commitment (a np that does not match com)
  const s3 = setup(REAL, 'ct/reveal3');
  const ch3 = helloVia(s3.sh, s3.phone, 1);
  const rv3 = s3.phone.onChallenge(ch3);
  const np2 = flip(rv3.np, 0);
  const calls3 = spy(() => { s3.sh.frame(1, { ...rv3, np: np2 }); });
  assert.ok(compared(calls3, ref.commit(np2), s3.phone.com), 'a wrong commitment is compared with com in constant time');
});

test('S6 HelperPairing: the typed 6-digit code is compared with codeP in constant time, for a right code and for a wrong one; a malformed entry never reaches the comparison', () => {
  const s = setup(REAL, 'ct/code');
  reachWaitHuman(s.sh, s.phone);
  const right = s.phone.code;
  const wrong = right === '000000' ? '000001' : '000000';
  const calls = spy(() => { s.sh.code(wrong); });
  assert.ok(compared(calls, Buffer.from(right), Buffer.from(wrong)), 'a wrong code is compared with codeP in constant time');
  const calls2 = spy(() => { s.sh.code(right); });
  assert.ok(compared(calls2, Buffer.from(right), Buffer.from(right)), 'the right code is compared with codeP in constant time');
  assert.ok(calls2.every(([a, b]) => a.length === b.length));
  const s2 = setup(REAL, 'ct/code2');
  reachWaitHuman(s2.sh, s2.phone);
  const calls3 = spy(() => { s2.sh.code('12ab56'); s2.sh.code('12345'); s2.sh.code(''); });
  assert.equal(calls3.length, 0, 'malformed entries are refused before any comparison with the code');
});

test('S6 HelperPairing: a whole honest pairing makes at least the four constant-time comparisons (mac0, commitment, macP, code) and every one has equal lengths', () => {
  const s = setup(REAL, 'ct/full');
  let sent = [];
  const calls = spy(() => {
    const { proof, effects } = reachWaitHuman(s.sh, s.phone);
    void proof; sent = sendTo(effects, 1);
    s.sh.code(s.phone.code);
    s.sh.frame(1, s.phone.tapAllow());
  });
  assert.ok(sent.some((f) => f.t === 'proof'));
  assert.ok(calls.length >= 4, `mac0, commitment, macP and the code: at least four comparisons, got ${calls.length}`);
  assert.ok(calls.every(([a, b]) => a.length === b.length));
});
