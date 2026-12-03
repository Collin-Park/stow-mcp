// S5, S6, S24 (b64u, ids), and the plain building blocks of src/bytes.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import * as B from '../../src/bytes.mjs';
import { StowError } from '../../src/errors.mjs';
import { vectors, bv } from './support/vec.mjs';
import { Prng, seedFor } from './support/prng.mjs';
import * as ref from './support/ref.mjs';

test('S24 b64u: every vector encodes to its text and decodes back to the bytes', () => {
  for (const e of vectors.b64u) {
    assert.equal(B.b64u(bv(e.bytes)), e.text, e.id);
    assert.deepEqual(B.unb64u(e.text), bv(e.bytes), e.id);
  }
});

test('S24 unb64u: padding, "+" "/", wrong length, non-canonical trailing bits, spaces and non-ASCII throw StowError bad_base64url', () => {
  for (const e of vectors.unb64uRefuse) {
    assert.throws(() => B.unb64u(e.text), (err) => err instanceof StowError && err.code === 'bad_base64url', JSON.stringify(e.text));
  }
});

test('S5 b64u: a 32-byte fingerprint is 43 characters with no padding', () => {
  const fp = crypto.createHash('sha256').update('x').digest();
  const t = B.b64u(fp);
  assert.equal(t.length, 43);
  assert.doesNotMatch(t, /[=+/]/);
  assert.equal(B.b64u(Buffer.alloc(0)), '');
  assert.equal(B.b64u(new Uint8Array([0xfb, 0xff])), '-_8');
});

test('S24 b64u property: unb64u(b64u(x)) = x for 500 seeded random byte strings (lengths 0..70)', (t) => {
  const seed = seedFor('b64u');
  t.diagnostic(`seed=${seed}`);
  const p = new Prng(seed);
  for (let i = 0; i < 500; i++) {
    const x = p.bytes(p.int(71));
    const text = B.b64u(x);
    assert.equal(text, x.toString('base64url'));
    assert.deepEqual(B.unb64u(text), x);
  }
});

test('S24 unb64u: every strict-canonical text of length 1 mod 4 is refused, and so is every text with a padded form', () => {
  assert.throws(() => B.unb64u('A'), (e) => e.code === 'bad_base64url');
  assert.throws(() => B.unb64u('AAAAA'), (e) => e.code === 'bad_base64url');
  assert.throws(() => B.unb64u('YQ=='), (e) => e.code === 'bad_base64url');
  assert.deepEqual(B.unb64u('YQ'), Buffer.from('a'));
  assert.deepEqual(B.unb64u(''), Buffer.alloc(0));
});

test('hexOf and fromHex: lower case out; odd length and non-hex in throw (no silent truncation)', () => {
  assert.equal(B.hexOf(new Uint8Array([0, 15, 255, 171])), '000fffab');
  assert.equal(B.hexOf(Buffer.alloc(0)), '');
  assert.deepEqual(B.fromHex('000fffab'), Buffer.from([0, 15, 255, 171]));
  assert.deepEqual(B.fromHex(''), Buffer.alloc(0));
  for (const bad of ['abc', '0', '0g', 'zz', 'ab cd', ' 00', '00 ', 'a-b-']) {
    assert.throws(() => B.fromHex(bad), undefined, JSON.stringify(bad));
  }
});

test('sha256, hmacSha256 and hkdfSha256 give the standard known answers', () => {
  assert.equal(B.sha256(Buffer.from('abc')).toString('hex'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(B.sha256(Buffer.alloc(0)).toString('hex'), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  // RFC 4231 test case 1 and 2
  assert.equal(B.hmacSha256(Buffer.alloc(20, 0x0b), Buffer.from('Hi There')).toString('hex'), 'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7');
  assert.equal(B.hmacSha256(Buffer.from('Jefe'), Buffer.from('what do ya want for nothing?')).toString('hex'), '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843');
  // RFC 5869 test case 1
  const okm = B.hkdfSha256({ ikm: Buffer.alloc(22, 0x0b), salt: Buffer.from('000102030405060708090a0b0c', 'hex'), info: Buffer.from('f0f1f2f3f4f5f6f7f8f9', 'hex'), length: 42 });
  assert.equal(okm.toString('hex'), '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865');
  assert.ok(Buffer.isBuffer(okm));
  // RFC 5869 test case 3 (empty salt and info)
  const okm3 = B.hkdfSha256({ ikm: Buffer.alloc(22, 0x0b), salt: Buffer.alloc(0), info: Buffer.alloc(0), length: 42 });
  assert.equal(okm3.toString('hex'), '8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8');
});

test('S6 ctEquals: equal, one bit apart, different length, empty, and Buffer against Uint8Array', () => {
  const a = Buffer.from('0123456789abcdef'.repeat(4), 'hex');
  assert.equal(a.length, 32);
  assert.equal(B.ctEquals(a, Buffer.from(a)), true);
  assert.equal(B.ctEquals(a, new Uint8Array(a)), true);
  const b = Buffer.from(a); b[31] ^= 1;
  assert.equal(B.ctEquals(a, b), false);
  const c = Buffer.from(a); c[0] ^= 0x80;
  assert.equal(B.ctEquals(a, c), false);
  assert.equal(B.ctEquals(a, a.subarray(0, 31)), false);
  assert.equal(B.ctEquals(a.subarray(0, 31), a), false);
  assert.equal(B.ctEquals(Buffer.alloc(0), Buffer.alloc(0)), true);
  assert.equal(B.ctEquals(Buffer.alloc(0), Buffer.alloc(1)), false);
});

test('S6 ctEquals: equal-length inputs go through crypto.timingSafeEqual exactly once, unequal lengths never reach it (it throws on them)', () => {
  const real = crypto.timingSafeEqual;
  const calls = [];
  crypto.timingSafeEqual = (x, y) => { calls.push([x.length, y.length]); return real(x, y); };
  syncBuiltinESMExports();
  try {
    assert.equal(B.ctEquals(Buffer.alloc(32, 1), Buffer.alloc(32, 1)), true);
    assert.equal(calls.length, 1, 'one timingSafeEqual call for equal lengths');
    assert.deepEqual(calls[0], [32, 32]);
    calls.length = 0;
    assert.equal(B.ctEquals(Buffer.alloc(32, 1), Buffer.alloc(31, 1)), false);
    assert.equal(calls.length, 0, 'timingSafeEqual is not called with unequal lengths');
  } finally {
    crypto.timingSafeEqual = real;
    syncBuiltinESMExports();
  }
});

test('S5 S6 pinMatches: all 32 bytes of the SHA-256 of the DER; any other pin length is false', () => {
  const der = Buffer.from('some certificate bytes');
  const pin = ref.sha(der);
  assert.equal(B.pinMatches(der, pin), true);
  assert.equal(B.pinMatches(new Uint8Array(der), new Uint8Array(pin)), true);
  const flipLast = Buffer.from(pin); flipLast[31] ^= 1;
  assert.equal(B.pinMatches(der, flipLast), false);
  const flipFirst = Buffer.from(pin); flipFirst[0] ^= 1;
  assert.equal(B.pinMatches(der, flipFirst), false);
  assert.equal(B.pinMatches(der, crypto.createHash('sha1').update(der).digest()), false, 'a 20-byte SHA-1 value fails the type');
  assert.equal(B.pinMatches(der, pin.subarray(0, 31)), false);
  assert.equal(B.pinMatches(der, Buffer.concat([pin, Buffer.from([0])])), false);
  assert.equal(B.pinMatches(der, pin.subarray(0, 4)), false, 'a 4-byte short id is never a pin');
  assert.equal(B.pinMatches(der, Buffer.alloc(0)), false);
  assert.equal(B.pinMatches(Buffer.from('other'), pin), false);
});

test('S6 pinMatches: two different certificates whose short ids are equal are told apart', () => {
  // birthday search for two inputs whose SHA-256 share the first 4 bytes (about 80,000 hashes, deterministic)
  const seen = new Map();
  let pair = null;
  for (let i = 0; !pair; i++) {
    const der = Buffer.from(`certificate-${i}`);
    const key = ref.sha(der).subarray(0, 4).toString('hex');
    if (seen.has(key)) pair = [seen.get(key), der]; else seen.set(key, der);
  }
  const [a, b] = pair;
  assert.notDeepEqual(a, b);
  assert.equal(ref.shortId(ref.sha(a)), ref.shortId(ref.sha(b)));
  assert.equal(B.pinMatches(a, ref.sha(a)), true);
  assert.equal(B.pinMatches(b, ref.sha(a)), false);
  assert.equal(B.pinMatches(a, ref.sha(b)), false);
});
