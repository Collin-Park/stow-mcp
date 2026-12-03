// S24 (enc vectors) and S25 (enc is injective), with a shrinking seeded property test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { enc } from '../../src/bytes.mjs';
import { vectors, bv } from './support/vec.mjs';
import { Prng, seedFor } from './support/prng.mjs';
import * as ref from './support/ref.mjs';

test('S24 enc: every vector of the shared file (empty list, empty fields, UTF-8, 65,535-byte fields)', () => {
  for (const e of vectors.enc) {
    const fields = e.fields.map(bv);
    if (e.throws) continue;
    const out = enc(fields);
    assert.ok(Buffer.isBuffer(out), e.id);
    if (e.hex !== undefined) assert.equal(out.toString('hex'), e.hex, e.id);
    else {
      assert.equal(out.length, e.length, e.id);
      assert.equal(ref.sha(out).toString('hex'), e.sha256, e.id);
    }
  }
});

test('S24 enc: a field over 65,535 bytes throws RangeError and no output exists', () => {
  for (const e of vectors.enc.filter((x) => x.throws)) {
    assert.throws(() => enc(e.fields.map(bv)), RangeError, e.id);
  }
  assert.throws(() => enc([Buffer.alloc(65536)]), RangeError);
  assert.throws(() => enc(['ok', Buffer.alloc(65536)]), RangeError, 'also as a later field');
  assert.doesNotThrow(() => enc([Buffer.alloc(65535)]));
});

test('S24 enc: strings are UTF-8, bytes and strings mix, 2-byte big-endian length', () => {
  assert.equal(enc(['ab', 'c']).toString('hex'), '00026162000163');
  assert.equal(enc(['a', 'bc']).toString('hex'), '00016100026263');
  assert.equal(enc([]).length, 0);
  assert.equal(enc(['']).toString('hex'), '0000');
  assert.equal(enc(['', '']).toString('hex'), '00000000');
  assert.equal(enc(['é€😀']).toString('hex'), '0009c3a9e282acf09f9880');
  assert.equal(enc([new Uint8Array([1])]).toString('hex'), '000101');
  assert.equal(enc([Buffer.alloc(300, 7)]).subarray(0, 4).toString('hex'), '012c0707');
  assert.equal(enc(['a', new Uint8Array([0x62, 0x63])]).toString('hex'), enc(['a', 'bc']).toString('hex'));
});

// ---- S25 ----
/** Independent decoder: the list of fields, or null when the bytes are not an enc output. */
function decode(buf) {
  const out = [];
  let o = 0;
  while (o < buf.length) {
    if (o + 2 > buf.length) return null;
    const n = buf.readUInt16BE(o);
    o += 2;
    if (o + n > buf.length) return null;
    out.push(Buffer.from(buf.subarray(o, o + n)));
    o += n;
  }
  return out;
}
const sameList = (a, b) => a.length === b.length && a.every((x, i) => Buffer.compare(x, b[i]) === 0);

function randomList(p) {
  const n = p.int(9);
  const lens = [0, 1, 2, 255, 256, 257, 300, 65535];
  return Array.from({ length: n }, () => {
    const r = p.int(10);
    const len = r === 0 ? 65535 : r === 1 ? p.pick(lens) : p.int(301);
    return p.bytes(len);
  });
}

/** Shrink a failing list: drop fields, then halve the long ones, while `fails` stays true. */
function shrink(list, fails) {
  let cur = list;
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 0; i < cur.length && !changed; i++) {
      const cand = cur.filter((_, j) => j !== i);
      if (fails(cand)) { cur = cand; changed = true; }
    }
    for (let i = 0; i < cur.length && !changed; i++) {
      if (cur[i].length > 1) {
        const cand = cur.map((x, j) => (j === i ? x.subarray(0, x.length >> 1) : x));
        if (fails(cand)) { cur = cand; changed = true; }
      }
    }
  }
  return cur;
}

test('S25 enc property: decode(enc(list)) = list for 3,000 seeded random lists (0..8 fields, 0..300 bytes, plus 65,535-byte fields)', (t) => {
  const seed = seedFor('enc-roundtrip');
  t.diagnostic(`seed=${seed}`);
  const p = new Prng(seed);
  const fails = (list) => { const d = decode(enc(list)); return d === null || !sameList(d, list); };
  for (let i = 0; i < 3000; i++) {
    const list = randomList(p);
    if (fails(list)) {
      const small = shrink(list, fails);
      assert.fail(`round trip broken; shrunk to ${small.length} fields with lengths [${small.map((x) => x.length)}], first bytes ${small.map((x) => x.subarray(0, 4).toString('hex'))}`);
    }
  }
});

test('S25 enc property: two different lists never give the same bytes (re-splits of one byte string, inserted empty fields, lengths 255/256/257), 3,000 seeded pairs', (t) => {
  const seed = seedFor('enc-injective');
  t.diagnostic(`seed=${seed}`);
  const p = new Prng(seed);
  const encOf = (l) => enc(l).toString('hex');
  const kinds = {
    resplit(l) { // same concatenation, other cut points
      const all = Buffer.concat(l);
      if (all.length < 2) return null;
      const cuts = [...new Set([p.int(all.length + 1), p.int(all.length + 1)])].sort((a, b) => a - b);
      const out = []; let prev = 0;
      for (const c of [...cuts, all.length]) { out.push(all.subarray(prev, c)); prev = c; }
      return out;
    },
    insertEmpty(l) { const out = [...l]; out.splice(p.int(out.length + 1), 0, Buffer.alloc(0)); return out; },
    mergeNeighbours(l) { if (l.length < 2) return null; const i = p.int(l.length - 1); return [...l.slice(0, i), Buffer.concat([l[i], l[i + 1]]), ...l.slice(i + 2)]; },
    flipByte(l) { const idx = l.findIndex((x) => x.length > 0); if (idx < 0) return null; const out = l.map((x) => Buffer.from(x)); out[idx][p.int(out[idx].length)] ^= 1; return out; },
    growField(l) { if (l.length === 0) return null; const i = p.int(l.length); const out = [...l]; out[i] = Buffer.concat([out[i], Buffer.from([0])]); return out; },
  };
  const names = Object.keys(kinds);
  let compared = 0;
  for (let i = 0; i < 3000; i++) {
    const a = randomList(p);
    const b = kinds[p.pick(names)](a);
    if (b === null || sameList(a, b) || b.some((x) => x.length > 65535)) continue;
    compared++;
    if (encOf(a) === encOf(b)) {
      assert.fail(`collision: [${a.map((x) => x.length)}] and [${b.map((x) => x.length)}] both encode to ${encOf(a).slice(0, 40)}...`);
    }
  }
  assert.ok(compared > 1500, `only ${compared} comparable pairs`);
});

test('S25 enc: the boundary lengths 255, 256, 257 and 65,535 keep a 2-byte length (a 1-byte length would collide)', () => {
  const a = enc([Buffer.alloc(256, 1)]);
  const b = enc([Buffer.alloc(0), Buffer.alloc(0)]);
  assert.notEqual(a.toString('hex'), b.toString('hex'));
  for (const n of [255, 256, 257, 65535]) {
    const e = enc([Buffer.alloc(n, 9)]);
    assert.equal(e.length, n + 2);
    assert.equal(e.readUInt16BE(0), n);
  }
  assert.notEqual(enc([Buffer.alloc(256, 0)]).toString('hex'), enc([Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0)]).toString('hex'));
});
