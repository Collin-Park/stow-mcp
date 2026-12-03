// QR payload (spec 2.1), the QR matrix and its terminal rendering (api-link-v1 6.5; S24 qr vectors, S92 size, S93 not here).
// The matrix is read back by an independent decoder (support/qrdecode.mjs) that is itself checked against the vendored encoder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { qrPayloadText, qrModules, neededSize, renderQr } from '../../src/qr.mjs';
import { vectors, bv } from './support/vec.mjs';
import { decodeQr, parseRendering } from './support/qrdecode.mjs';
import { Prng, seedFor } from './support/prng.mjs';

const SAMPLE = 'STOW1|ERERERERERERERERERERERERERERERERERERERERERE|MzMzMzMzMzMzMzMzMzMzMw|192.168.1.23:49517';

test('S24 qrPayloadText: every `qr` vector gives its payload and its length', () => {
  assert.ok(vectors.qr.length >= 9);
  for (const e of vectors.qr) {
    const t = qrPayloadText(bv(e.fpH), bv(e.s), e.ip, e.port);
    assert.equal(t, e.payload, e.id);
    assert.equal(t.length, e.length, e.id);
    assert.ok(t.length >= 86 && t.length <= 94);
  }
  assert.equal(qrPayloadText(Buffer.alloc(32, 0x11), Buffer.alloc(16, 0x33), '192.168.1.23', 49517), SAMPLE);
});

test('S24 qrPayloadText: shortest (10.0.0.1:1024) is 86 characters and longest (192.168.255.255:65535) is 94', () => {
  assert.equal(qrPayloadText(Buffer.alloc(32, 1), Buffer.alloc(16, 2), '10.0.0.1', 1024).length, 86);
  assert.equal(qrPayloadText(Buffer.alloc(32, 1), Buffer.alloc(16, 2), '192.168.255.255', 65535).length, 94);
});

test('S24 qrPayloadText: fpH must be 32 bytes and the secret 16 bytes, anything else throws', () => {
  assert.equal(qrPayloadText(Buffer.alloc(32), Buffer.alloc(16), '10.0.0.1', 1024).startsWith('STOW1|'), true);
  for (const n of [0, 20, 31, 33]) assert.throws(() => qrPayloadText(Buffer.alloc(n), Buffer.alloc(16), '10.0.0.1', 1024), undefined, `fpH ${n}`);
  for (const n of [0, 15, 17, 32]) assert.throws(() => qrPayloadText(Buffer.alloc(32), Buffer.alloc(n), '10.0.0.1', 1024), undefined, `secret ${n}`);
});

test('S24 qrPayloadText: Uint8Array input gives the same text as Buffer input; the port is plain decimal with no padding', () => {
  const a = qrPayloadText(new Uint8Array(32).fill(7), new Uint8Array(16).fill(9), '172.16.0.5', 5000);
  const b = qrPayloadText(Buffer.alloc(32, 7), Buffer.alloc(16, 9), '172.16.0.5', 5000);
  assert.equal(a, b);
  assert.ok(a.endsWith('|172.16.0.5:5000'));
});

test('QR matrix: the payload becomes a 37x37 boolean matrix (version 5, level L) that the independent decoder reads back exactly', () => {
  for (const e of vectors.qr) {
    const m = qrModules(e.payload);
    assert.equal(m.length, 37, e.id);
    for (const row of m) { assert.equal(row.length, 37); for (const v of row) assert.equal(typeof v, 'boolean'); }
    const d = decodeQr(m);
    assert.equal(d.text, e.payload, e.id);
    assert.equal(d.level, 'L');
    assert.equal(d.version, 5);
  }
});

test('QR matrix: 150 seeded random payloads decode to themselves; finder patterns and the timing line are where the standard puts them', (t) => {
  const seed = seedFor('qr-modules');
  t.diagnostic(`seed=${seed}`);
  const p = new Prng(seed);
  for (let i = 0; i < 150; i++) {
    const text = qrPayloadText(p.bytes(32), p.bytes(16), `10.${p.int(256)}.${p.int(256)}.${1 + p.int(254)}`, 1024 + p.int(64512));
    const m = qrModules(text);
    assert.equal(decodeQr(m).text, text);
    for (const [ox, oy] of [[0, 0], [30, 0], [0, 30]]) {
      for (let k = 0; k < 7; k++) { assert.equal(m[oy][ox + k], true); assert.equal(m[oy + 6][ox + k], true); assert.equal(m[oy + k][ox], true); assert.equal(m[oy + k][ox + 6], true); }
      assert.equal(m[oy + 3][ox + 3], true);
      assert.equal(m[oy + 1][ox + 1], false);
    }
    for (let k = 8; k < 29; k++) assert.equal(m[6][k], k % 2 === 0, 'timing row');
  }
});

test('QR matrix: other text lengths use the smallest fitting version at level L (hi = 21x21, 100 characters = 41x41 or smaller than 45)', () => {
  const small = qrModules('hi');
  assert.equal(small.length, 21);
  assert.equal(decodeQr(small).text, 'hi');
  const mid = qrModules('x'.repeat(40));
  assert.equal(decodeQr(mid).text, 'x'.repeat(40));
  assert.equal(mid.length, 17 + 4 * decodeQr(mid).version);
  assert.equal(decodeQr(mid).version, 3);
});

test('QR matrix: the same text always gives the same matrix', () => {
  assert.deepEqual(qrModules(SAMPLE), qrModules(SAMPLE));
});

// v1.9.2 (S197) changed this test: the three text lines under the code replace the four (no blank line), so the rows are ceil(...) + 3.
test('S92 S197 neededSize: columns = n + 2 margin, rows = ceil((n + 2 margin) / 2) + 3; 37 modules need 24 rows and 41 columns', () => {
  assert.deepEqual(neededSize(37), { rows: 24, columns: 41 });
  assert.deepEqual(neededSize(37, 2), { rows: 24, columns: 41 });
  assert.deepEqual(neededSize(37, 3), { rows: 25, columns: 43 });
  assert.deepEqual(neededSize(37, 4), { rows: 26, columns: 45 });
  assert.deepEqual(neededSize(21), { rows: 16, columns: 25 });
  assert.deepEqual(neededSize(25), { rows: 18, columns: 29 });
  assert.deepEqual(neededSize(29, 2), { rows: 20, columns: 33 });
});

test('S92 S197 renderQr: a window one row or one column too small is refused with the exact need; the exact window works; margin is 2', () => {
  const tooFewRows = renderQr(SAMPLE, { rows: 23, columns: 80 });
  assert.deepEqual(tooFewRows, { ok: false, reason: 'window_too_small', needRows: 24, needColumns: 41 });
  const tooFewCols = renderQr(SAMPLE, { rows: 50, columns: 40 });
  assert.deepEqual(tooFewCols, { ok: false, reason: 'window_too_small', needRows: 24, needColumns: 41 });
  const small = renderQr(SAMPLE, { rows: 24, columns: 80 });
  assert.equal(small.ok, true, 'a default 80x24 window gets the QR (S197)');
  const ok = renderQr(SAMPLE, { rows: 24, columns: 41 });
  assert.equal(ok.ok, true);
  assert.equal(ok.margin, 2);
  assert.equal(ok.lines.length, 21);
  const big = renderQr(SAMPLE, { rows: 100, columns: 300 });
  assert.equal(big.ok, true);
  assert.deepEqual(big.lines, ok.lines, 'a bigger window changes nothing');
});

test('S92 S201 renderQr: blanks and lower half blocks on the 256-colour codes 16 and 231 (no 24-bit colour); every line sets its colours first and resets at its end; width is n + 2 margin', () => {
  const r = renderQr(SAMPLE, { rows: 24, columns: 41 });
  assert.equal(r.ok, true);
  const parsed = parseRendering(r.lines);
  assert.deepEqual(parsed.problems, []);
  assert.equal(parsed.width, 41);
  assert.equal(r.lines.length, 21);
  for (const line of r.lines) {
    assert.match(line, /48;5;(16|231)/, 'a 256-colour background');
    assert.doesNotMatch(line, /38;2|48;2/, 'no 24-bit colour: older macOS Terminal versions do not know it');
    assert.match(line, /^\u001b\[/, 'the line starts with its colours');
    assert.ok(line.endsWith('\u001b[0m'), 'reset at the line end');
  }
});

test('S92 renderQr: the drawing is the matrix with a 2-module white margin on all four sides, and the independent decoder reads it back', () => {
  const m = qrModules(SAMPLE);
  const r = renderQr(SAMPLE, { rows: 24, columns: 41 });
  const { modules } = parseRendering(r.lines);
  assert.equal(modules.length, 42, '21 lines of two module rows');
  const M = 2;
  for (let y = 0; y < modules.length; y++) {
    for (let x = 0; x < 41; x++) {
      const inside = y >= M && y < M + 37 && x >= M && x < M + 37;
      const want = inside ? m[y - M][x - M] : false;
      assert.equal(modules[y][x], want, `module row ${y} column ${x}`);
    }
  }
  const inner = modules.slice(M, M + 37).map((row) => row.slice(M, M + 37));
  assert.equal(decodeQr(inner).text, SAMPLE);
});

test('S92 renderQr: a larger margin is honoured and counted (3 modules: 43 columns, 22 lines, window 26x43)', () => {
  const r = renderQr(SAMPLE, { rows: 25, columns: 43, margin: 3 });
  assert.equal(r.ok, true);
  assert.equal(r.margin, 3);
  assert.equal(r.lines.length, 22);
  const { modules, width, problems } = parseRendering(r.lines);
  assert.deepEqual(problems, []);
  assert.equal(width, 43);
  assert.equal(decodeQr(modules.slice(3, 40).map((row) => row.slice(3, 40))).text, SAMPLE);
  const refused = renderQr(SAMPLE, { rows: 24, columns: 41, margin: 3 });
  assert.deepEqual(refused, { ok: false, reason: 'window_too_small', needRows: 25, needColumns: 43 });
});

test('S92 renderQr: the margin never goes below 2 modules (margin 0 or 1 is raised or refused, never drawn)', () => {
  for (const margin of [0, 1]) {
    const r = renderQr(SAMPLE, { rows: 24, columns: 41, margin });
    if (r.ok) {
      assert.ok(r.margin >= 2, `margin ${margin} drew ${r.margin}`);
      const { modules } = parseRendering(r.lines);
      for (let x = 0; x < modules[0].length; x++) { assert.equal(modules[0][x], false); assert.equal(modules[1][x], false); }
    }
  }
});

test('S33 S138 renderQr: the output holds no payload text, no fingerprint text and no secret text', () => {
  const r = renderQr(SAMPLE, { rows: 24, columns: 41 });
  const all = r.lines.join('\n');
  assert.doesNotMatch(all, /STOW1/);
  assert.doesNotMatch(all, /ERERERER|MzMzMzMz|192\.168\.1\.23/);
  assert.equal(r.ok, true);
});

test('S92 renderQr: a smaller QR (21x21, text "hi") draws 13 lines of 25 columns and decodes', () => {
  const r = renderQr('hi', { rows: 16, columns: 25 });
  assert.equal(r.ok, true);
  assert.equal(r.lines.length, 13);
  const { modules, width } = parseRendering(r.lines);
  assert.equal(width, 25);
  assert.equal(decodeQr(modules.slice(2, 23).map((row) => row.slice(2, 23))).text, 'hi');
});
