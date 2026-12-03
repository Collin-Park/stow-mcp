// S24 (every function against the shared vectors), S111, S23 (mutation table), S5, S8 (lengths) for src/link_crypto.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../../src/link_crypto.mjs';
import { vectors, bv } from './support/vec.mjs';
import { Prng, seedFor } from './support/prng.mjs';
import * as ref from './support/ref.mjs';

const inputs = (s) => Object.fromEntries(Object.entries(s.in).map(([k, v]) => [k, bv(v)]));

test('S24 link_crypto: METHOD_QR is the byte 0x01', () => {
  assert.equal(L.METHOD_QR, 0x01);
});

test('S24 link_crypto: commit, deriveK, mac0, macP, macH, confirm and codeP reproduce all 35 vector sets', () => {
  for (const s of vectors.sets) {
    const i = inputs(s);
    const k = L.deriveK(i.s, i.fpH);
    assert.ok(Buffer.isBuffer(k) && k.length === 32, s.id);
    assert.equal(L.commit(i.np).toString('hex'), s.out.commit, `${s.id} commit`);
    assert.equal(k.toString('hex'), s.out.K, `${s.id} K`);
    assert.equal(L.mac0(k, i.fpP, L.commit(i.np)).toString('hex'), s.out.mac0, `${s.id} mac0`);
    assert.equal(L.macP(k, i.fpP, i.fpH, i.nh, i.np).toString('hex'), s.out.macP, `${s.id} macP`);
    assert.equal(L.macH(k, i.fpH, i.fpP, i.np, i.nh).toString('hex'), s.out.macH, `${s.id} macH`);
    assert.equal(L.confirm(k, i.fpP, i.fpH, i.nh, i.np).toString('hex'), s.out.confirm, `${s.id} confirm`);
    assert.equal(L.codeP(k, i.fpP, i.fpH, i.nh, i.np), s.out.codeP, `${s.id} codeP`);
  }
});

test('S24 link_crypto: codeP is a string of 6 digits and keeps its leading zeros (000188)', () => {
  const byId = Object.fromEntries(vectors.sets.map((s) => [s.id, s]));
  const i = inputs(byId.set2);
  const k = L.deriveK(i.s, i.fpH);
  const code = L.codeP(k, i.fpP, i.fpH, i.nh, i.np);
  assert.equal(typeof code, 'string');
  assert.equal(code, '000188');
  const withZero = vectors.sets.filter((s) => s.out.codeP.startsWith('0'));
  assert.ok(withZero.length >= 9, 'the vectors hold at least 9 codes with a leading zero');
  for (const s of withZero) {
    const j = inputs(s);
    assert.equal(L.codeP(L.deriveK(j.s, j.fpH), j.fpP, j.fpH, j.nh, j.np), s.out.codeP, s.id);
  }
});

test('S24 link_crypto: the `extra` vectors (swapped arguments) give their own values, different from the set value', () => {
  const byId = Object.fromEntries(vectors.sets.map((s) => [s.id, s]));
  for (const e of vectors.extra) {
    const i = inputs(byId[e.set]);
    const k = L.deriveK(i.s, i.fpH);
    const got = L[e.fn](k, ...e.args.map((n) => i[n])).toString('hex');
    assert.equal(got, e.out, e.id);
    const [setId, fn] = e.differsFrom.split('.');
    assert.notEqual(got, byId[setId].out[fn], `${e.id} differs from ${e.differsFrom}`);
  }
});

test('S24 S5 link_crypto: fingerprint, shortId and longId reproduce the fp and ids vectors', () => {
  for (const e of vectors.fp) {
    const fp = L.fingerprint(bv(e.der));
    assert.equal(fp.toString('hex'), e.fp, e.id);
    assert.equal(L.shortId(fp), e.short, e.id);
    assert.equal(L.longId(fp), e.long, e.id);
  }
  for (const e of vectors.ids) {
    const fp = Buffer.from(e.fp, 'hex');
    assert.equal(L.shortId(fp), e.short, e.id);
    assert.equal(L.longId(fp), e.long, e.id);
    assert.match(L.shortId(fp), /^[0-9a-f]{4} [0-9a-f]{4}$/);
    assert.match(L.longId(fp), /^[0-9a-f]{16}$/);
  }
  assert.equal(L.shortId(Buffer.alloc(32, 0x11)), '1111 1111');
  assert.equal(L.longId(Buffer.alloc(32, 0x11)), '1111111111111111');
});

test('S5 link_crypto: shortId and longId refuse anything that is not a 32-byte fingerprint', () => {
  assert.equal(L.shortId(Buffer.alloc(32, 0xab)), 'abab abab');
  assert.equal(L.longId(Buffer.alloc(32, 0xab)), 'abababababababab');
  for (const n of [0, 4, 8, 20, 31, 33]) {
    assert.throws(() => L.shortId(Buffer.alloc(n)), RangeError, `shortId ${n}`);
    assert.throws(() => L.longId(Buffer.alloc(n)), RangeError, `longId ${n}`);
  }
});

const B = (n, v = 0x07) => Buffer.alloc(n, v);
const WRONG = (n) => [n - 1, n + 1, 0];

test('S8 P38 link_crypto: wrong lengths throw RangeError (fingerprints, MACs, the key K and the commitment com 32 bytes; secret and nonces 16 bytes), on every function and every argument', () => {
  const k = B(32), fp = B(32), np = B(16), nh = B(16), s = B(16), com = B(32);
  const cases = [
    ['fingerprint-less commit(np)', (np2) => L.commit(np2), [np], [16]],
    ['deriveK(secret, fpH)', (...a) => L.deriveK(...a), [s, fp], [16, 32]],
    ['mac0(k, fpP, com)', (...a) => L.mac0(...a), [k, fp, com], [32, 32, 32]],
    ['macP(k, fpP, fpH, nh, np)', (...a) => L.macP(...a), [k, fp, fp, nh, np], [32, 32, 32, 16, 16]],
    ['macH(k, fpH, fpP, np, nh)', (...a) => L.macH(...a), [k, fp, fp, np, nh], [32, 32, 32, 16, 16]],
    ['codeP(k, fpP, fpH, nh, np)', (...a) => L.codeP(...a), [k, fp, fp, nh, np], [32, 32, 32, 16, 16]],
    ['confirm(k, fpP, fpH, nh, np)', (...a) => L.confirm(...a), [k, fp, fp, nh, np], [32, 32, 32, 16, 16]],
  ];
  for (const [name, fn, good, sizes] of cases) {
    assert.doesNotThrow(() => fn(...good), name);
    sizes.forEach((size, idx) => {
      for (const bad of WRONG(size)) {
        const args = good.map((g, j) => (j === idx ? B(bad) : g));
        assert.throws(() => fn(...args), RangeError, `${name} argument ${idx} with ${bad} bytes (api 2.1: Node throws RangeError, and returns no output)`);
      }
    });
  }
});

test('S111 macP and macH differ for the same inputs, and a macH is never a valid macP of the same session (and the other way round)', () => {
  const p = new Prng(seedFor('s111'));
  for (let i = 0; i < 100; i++) {
    const k = p.bytes(32), fpP = p.bytes(32), fpH = p.bytes(32), nh = p.bytes(16), np = p.bytes(16);
    const mp = L.macP(k, fpP, fpH, nh, np), mh = L.macH(k, fpH, fpP, np, nh);
    assert.notDeepEqual(mp, mh);
    assert.notDeepEqual(L.macP(k, fpH, fpP, np, nh), mh, 'the same field order but the other label is still different');
    assert.notDeepEqual(L.confirm(k, fpP, fpH, nh, np), mp);
    assert.notDeepEqual(L.confirm(k, fpP, fpH, nh, np), mh);
    assert.notDeepEqual(L.mac0(k, fpP, np.length === 16 ? L.commit(np) : mp), mp);
  }
});

test('S23 mutation table: change each input of every MAC, one at a time, and the output changes; K and secret change everything', () => {
  const p = new Prng(seedFor('s23'));
  const flip = (b, i) => { const c = Buffer.from(b); c[i % c.length] ^= 1 << (i % 8); return c; };
  for (let round = 0; round < 25; round++) {
    const s = p.bytes(16), fpH = p.bytes(32), fpP = p.bytes(32), nh = p.bytes(16), np = p.bytes(16);
    const k = L.deriveK(s, fpH);
    const base = {
      commit: L.commit(np), K: k, mac0: L.mac0(k, fpP, L.commit(np)), macP: L.macP(k, fpP, fpH, nh, np), macH: L.macH(k, fpH, fpP, np, nh),
      confirm: L.confirm(k, fpP, fpH, nh, np), codeIn: L.codeP(k, fpP, fpH, nh, np),
    };
    const at = p.int(256);
    // K changes with the secret and with the salt fpH
    assert.notDeepEqual(L.deriveK(flip(s, at), fpH), k);
    assert.notDeepEqual(L.deriveK(s, flip(fpH, at)), k);
    // each MAC input
    const k2 = L.deriveK(flip(s, at), fpH);
    assert.notDeepEqual(L.mac0(k2, fpP, L.commit(np)), base.mac0, 'mac0 K');
    assert.notDeepEqual(L.mac0(k, flip(fpP, at), L.commit(np)), base.mac0, 'mac0 fpP');
    assert.notDeepEqual(L.mac0(k, fpP, flip(L.commit(np), at)), base.mac0, 'mac0 com');
    assert.notDeepEqual(L.macP(k2, fpP, fpH, nh, np), base.macP, 'macP K');
    assert.notDeepEqual(L.macP(k, flip(fpP, at), fpH, nh, np), base.macP, 'macP fpP');
    assert.notDeepEqual(L.macP(k, fpP, flip(fpH, at), nh, np), base.macP, 'macP fpH');
    assert.notDeepEqual(L.macP(k, fpP, fpH, flip(nh, at), np), base.macP, 'macP nh');
    assert.notDeepEqual(L.macP(k, fpP, fpH, nh, flip(np, at)), base.macP, 'macP np');
    assert.notDeepEqual(L.macH(k2, fpH, fpP, np, nh), base.macH, 'macH K');
    assert.notDeepEqual(L.macH(k, flip(fpH, at), fpP, np, nh), base.macH, 'macH fpH');
    assert.notDeepEqual(L.macH(k, fpH, flip(fpP, at), np, nh), base.macH, 'macH fpP');
    assert.notDeepEqual(L.macH(k, fpH, fpP, flip(np, at), nh), base.macH, 'macH np');
    assert.notDeepEqual(L.macH(k, fpH, fpP, np, flip(nh, at)), base.macH, 'macH nh');
    assert.notDeepEqual(L.confirm(k2, fpP, fpH, nh, np), base.confirm, 'confirm K');
    assert.notDeepEqual(L.confirm(k, flip(fpP, at), fpH, nh, np), base.confirm, 'confirm fpP');
    assert.notDeepEqual(L.confirm(k, fpP, flip(fpH, at), nh, np), base.confirm, 'confirm fpH');
    assert.notDeepEqual(L.confirm(k, fpP, fpH, flip(nh, at), np), base.confirm, 'confirm nh');
    assert.notDeepEqual(L.confirm(k, fpP, fpH, nh, flip(np, at)), base.confirm, 'confirm np');
    // swapped arguments (S23 "swapped fingerprints", S111)
    assert.notDeepEqual(L.macP(k, fpH, fpP, nh, np), base.macP, 'macP fpP/fpH swapped');
    assert.notDeepEqual(L.macP(k, fpP, fpH, np, nh), base.macP, 'macP nh/np swapped');
    assert.notDeepEqual(L.confirm(k, fpH, fpP, nh, np), base.confirm, 'confirm fingerprints swapped');
    // the code: other inputs give other codes at least most of the time (a 6-digit value can collide, so count)
  }
});

test('S23 codeP depends on every input: 200 one-input changes give at most 3 equal codes (chance level is about 0.0002 each)', () => {
  const p = new Prng(seedFor('s23-code'));
  let equal = 0, total = 0;
  for (let i = 0; i < 40; i++) {
    const k = p.bytes(32), fpP = p.bytes(32), fpH = p.bytes(32), nh = p.bytes(16), np = p.bytes(16);
    const base = L.codeP(k, fpP, fpH, nh, np);
    const variants = [L.codeP(p.bytes(32), fpP, fpH, nh, np), L.codeP(k, p.bytes(32), fpH, nh, np), L.codeP(k, fpP, p.bytes(32), nh, np), L.codeP(k, fpP, fpH, p.bytes(16), np), L.codeP(k, fpP, fpH, nh, p.bytes(16))];
    for (const v of variants) { total++; if (v === base) equal++; }
    assert.notEqual(L.codeP(k, fpH, fpP, nh, np) === base && L.codeP(k, fpP, fpH, np, nh) === base, true, 'swapping both pairs must not keep the code');
  }
  assert.equal(total, 200);
  assert.ok(equal <= 3, `${equal} of ${total} codes stayed equal`);
});

test('S24 link_crypto: input objects may be Uint8Array or Buffer and are not changed', () => {
  const byId = Object.fromEntries(vectors.sets.map((s) => [s.id, s]));
  const i = inputs(byId.set1);
  const u = (b) => new Uint8Array(b);
  const before = Buffer.concat([i.s, i.fpH, i.fpP, i.nh, i.np]);
  const k = L.deriveK(u(i.s), u(i.fpH));
  assert.equal(L.macP(k, u(i.fpP), u(i.fpH), u(i.nh), u(i.np)).toString('hex'), byId.set1.out.macP);
  assert.deepEqual(Buffer.concat([i.s, i.fpH, i.fpP, i.nh, i.np]), before);
});

test('S24 link_crypto: matches the Appendix B reference module on 300 seeded random sets', (t) => {
  const seed = seedFor('link-crypto-random');
  t.diagnostic(`seed=${seed}`);
  const p = new Prng(seed);
  for (let i = 0; i < 300; i++) {
    const s = p.bytes(16), fpH = p.bytes(32), fpP = p.bytes(32), nh = p.bytes(16), np = p.bytes(16);
    const k = L.deriveK(s, fpH);
    assert.deepEqual(k, ref.K(s, fpH));
    assert.deepEqual(L.commit(np), ref.commit(np));
    assert.deepEqual(L.mac0(k, fpP, L.commit(np)), ref.mac0(k, fpP, ref.commit(np)));
    assert.deepEqual(L.macP(k, fpP, fpH, nh, np), ref.macP(k, fpP, fpH, nh, np));
    assert.deepEqual(L.macH(k, fpH, fpP, np, nh), ref.macH(k, fpH, fpP, np, nh));
    assert.deepEqual(L.confirm(k, fpP, fpH, nh, np), ref.confirm(k, fpP, fpH, nh, np));
    assert.equal(L.codeP(k, fpP, fpH, nh, np), ref.codeP(k, fpP, fpH, nh, np));
  }
});
