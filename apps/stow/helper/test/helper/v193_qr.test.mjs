// v1.9.3 QR round (spec-link S201; decisions Q1 of drafts/v193-qr.md). Written from the spec and the decisions only; the code that draws the
// QR was not read.
//
// Why it works. The measured fault: on 2026-12-01 a phone (ML Kit) could not read the code that macOS Terminal (profile "Basic") showed, and
// two other readers could not read its screenshot. A cell there is 14 x 28 pixels and the ink of a block glyph covers only the pixel rows
// 5 to 26, so black glyphs on a white background leave a white line of 6 pixels between two text rows. The earlier check (M9, 50 of 50
// decoded) read the ideal matrix, so it could not see this. Two kinds of tests judge the fix:
//   1. the rule itself, cell by cell (a property test over random payloads): every cell sets its background; two equal halves are a blank
//      on that colour; two different halves are the LOWER half block on the colour of the upper half; 256-colour codes 16 and 231 only;
//      a reset at the end of each line; no full block, no upper half block, no 24-bit colour, no theme colour;
//   2. the outcome, in pixels: the lines go through a terminal model (support/termpix.mjs) that paints the cells at 14 x 28 pixels with the
//      ink of the half block limited to a glyph box (a) rows 5..27 (measured), (b) 8..28, (c) 0..28, and a camera model (blur of 0, 2
//      and 4 pixels); the finder patterns must show 1:1:3:1:1, every module must have at least 60 percent of its area in the right
//      colour, no run of the wrong colour longer than 2 pixels may stand between two modules of one colour, and the independent decoder
//      must read the payload from the sampled pixels. The self-checks show that the reader fails for the old drawing and for the upper
//      half block in (a), so a pass is not a property of a lenient reader.
import test from 'node:test';
import assert from 'node:assert/strict';
import { qrPayloadText, qrModules, renderQr } from '../../src/qr.mjs';
import { Terminal } from '../../src/terminal.mjs';
import { StdinQueue, Capture } from './support/misc.mjs';
import { parseRendering } from '../crypto/support/qrdecode.mjs';
import { Prng, seedFor } from '../crypto/support/prng.mjs';
import { cellsOfLines, oracleCells, legacyCells, upperHalfCells, checkLines, GLYPH_BOXES } from '../crypto/support/termpix.mjs';

const SAMPLE = 'STOW1|ERERERERERERERERERERERERERERERERERERERERERE|MzMzMzMzMzMzMzMzMzMzMw|192.168.1.23:49517';
const BIG = { rows: 200, columns: 300 };
const BOXES = Object.keys(GLYPH_BOXES);

/** a random payload of the real shape, or (every fourth case) a random text of another length, so other QR versions are drawn too */
function randomText(prng, i) {
  if (i % 4 === 3) return Array.from({ length: 1 + prng.int(118) }, () => String.fromCharCode(33 + prng.int(90))).join('');
  const ip = prng.pick([() => `10.${prng.int(256)}.${prng.int(256)}.${1 + prng.int(254)}`, () => `192.168.${prng.int(256)}.${1 + prng.int(254)}`, () => `172.16.${prng.int(256)}.${1 + prng.int(254)}`])();
  return qrPayloadText(prng.bytes(32), prng.bytes(16), ip, 1024 + prng.int(64512));
}

/** lines to colours the way a person's terminal would show them: what the rule S201 allows in a line */
const SGR_ALLOWED = /^(0|(?:(?:38|48);5;(?:16|231))(?:;(?:38|48);5;(?:16|231))*)$/;

test('S201 renderQr, 60 random texts (seeded): every cell is exactly what the rule says: equal halves a blank on that colour, different halves the lower half block with the upper colour as its background', () => {
  const seed = seedFor('v193-cells');
  const prng = new Prng(seed);
  let blanks = 0, halves = 0;
  for (let i = 0; i < 60; i++) {
    const text = randomText(prng, i);
    const margin = prng.pick([2, 2, 2, 3, 4]);
    const m = qrModules(text);
    const r = renderQr(text, { ...BIG, margin });
    assert.equal(r.ok, true, `seed ${seed} case ${i}`);
    assert.equal(r.margin, margin);
    const want = oracleCells(m, margin);
    const got = cellsOfLines(r.lines);
    assert.deepEqual(got.unknown, [], `seed ${seed} case ${i}: the terminal model understood every byte`);
    assert.equal(got.rows, want.length, `seed ${seed} case ${i}: ${want.length} lines`);
    assert.equal(got.cols, m.length + 2 * margin);
    for (let y = 0; y < want.length; y++) for (let x = 0; x < got.cols; x++) {
      const w = want[y][x], g = got.cells[y][x];
      const at = `seed ${seed} case ${i} line ${y} column ${x}`;
      assert.equal(g.ch, w.ch, `${at}: character`);
      assert.equal(g.bg, w.bg, `${at}: background`);
      if (w.fg !== null) assert.equal(g.fg, w.fg, `${at}: foreground of a lower half block`);
      if (w.ch === ' ') blanks++; else halves++;
    }
  }
  assert.ok(blanks > 1000 && halves > 500, `both kinds of cell were seen (${blanks} blanks, ${halves} half blocks)`);
});

test('S201 renderQr: only the blank and the lower half block are drawn (no upper half block, no full block), every colour code is one of 38;5;16, 38;5;231, 48;5;16, 48;5;231 and 0 (no 24-bit colour, no theme colour), each line ends with one reset', () => {
  const prng = new Prng(seedFor('v193-chars'));
  for (let i = 0; i < 12; i++) {
    const text = i === 0 ? SAMPLE : randomText(prng, i);
    const r = renderQr(text, BIG);
    assert.equal(r.ok, true);
    for (const [li, line] of r.lines.entries()) {
      const plain = line.replace(/\x1b\[[0-9;]*m/g, '');
      assert.match(plain, /^[ ▄]+$/, `case ${i} line ${li}: only blank and U+2584`);
      for (const m of line.matchAll(/\x1b\[([0-9;]*)m/g)) assert.match(m[1], SGR_ALLOWED, `case ${i} line ${li}: ESC[${m[1]}m`);
      assert.ok(line.endsWith('\x1b[0m'), `case ${i} line ${li}: reset at the end`);
      assert.equal(line.split('\x1b[0m').length - 1, 1, `case ${i} line ${li}: one reset, at the end`);
    }
    assert.deepEqual(parseRendering(r.lines).problems, [], `case ${i}`);
  }
});

test('S201 renderQr: the margin of 2 modules stays: the first two module rows, the last module rows past the code, and two cells on each side are blanks on white (231)', () => {
  const r = renderQr(SAMPLE, BIG);
  const { cells } = cellsOfLines(r.lines);
  assert.equal(cells.length, 21);
  assert.equal(cells[0].length, 41);
  for (const c of cells[0]) assert.deepEqual([c.ch, c.bg], [' ', '256:231'], 'the first line is the two margin rows: blank on white');
  for (const c of cells[20]) assert.deepEqual([c.ch, c.bg], [' ', '256:231'], 'the last line: the margin row and the row past the code');
  for (let y = 0; y < 21; y++) for (const x of [0, 1, 39, 40]) assert.deepEqual([cells[y][x].ch, cells[y][x].bg], [' ', '256:231'], `line ${y} column ${x}`);
});

test('S201 renderQr: the first finder pattern is drawn as the rule says: its top ring row is a blank on black over the corners and a lower half block (black background, white foreground) over the white row under it', () => {
  const r = renderQr(SAMPLE, BIG);
  const { cells } = cellsOfLines(r.lines);
  // the code starts at module (2, 2); line 1 holds the module rows 2 (ring, dark across 7 modules) and 3 (dark, five light, dark)
  assert.deepEqual([cells[1][2].ch, cells[1][2].bg], [' ', '256:16'], 'the corner: both halves dark = a blank on black');
  for (let x = 3; x <= 7; x++) assert.deepEqual([cells[1][x].ch, cells[1][x].bg, cells[1][x].fg], ['\u2584', '256:16', '256:231'], `column ${x}: upper dark, lower light`);
  assert.deepEqual([cells[1][8].ch, cells[1][8].bg], [' ', '256:16']);
  assert.deepEqual([cells[1][9].ch, cells[1][9].bg], [' ', '256:231'], 'the separator: light on light');
});

test('S201 Terminal.printRaw takes every line that renderQr draws (the one path to stdout that is not stripped) and writes them byte for byte', () => {
  const stdin = new StdinQueue();
  const stdout = new Capture({ isTTY: true, columns: 120, rows: 50 });
  const term = new Terminal({ stdin, stdout, stderr: new Capture({ isTTY: true }), isTTY: true });
  const r = renderQr(SAMPLE, BIG);
  term.printRaw(r.lines);
  assert.equal(stdout.text(), r.lines.map((l) => `${l}\n`).join(''));
});

// ---------------------------------------------------------------- the outcome, in pixels (Q1 check)
for (const box of BOXES) {
  test(`S201 the code that renderQr draws is readable in a terminal whose block glyphs have the ink rows ${GLYPH_BOXES[box][0]}..${GLYPH_BOXES[box][1]} of the 28 (${box}), sharp and blurred (sigma 2 and 4 pixels): finder patterns 1:1:3:1:1, 60 percent of each module, no gap longer than 2 pixels, decoded payload`, () => {
    const r = renderQr(SAMPLE, BIG);
    const problems = checkLines(r.lines, qrModules(SAMPLE), r.margin, box, { expectText: SAMPLE });
    assert.deepEqual(problems.slice(0, 5), [], `${problems.length} problems`);
  });
}

test('S201 the same, for 6 random payloads and one random text of another length, in the measured glyph box (a)', () => {
  const prng = new Prng(seedFor('v193-pixels'));
  for (let i = 0; i < 7; i++) {
    const text = i === 6 ? 'hello' : randomText(prng, i);
    const r = renderQr(text, BIG);
    const problems = checkLines(r.lines, qrModules(text), r.margin, 'a', { expectText: text });
    assert.deepEqual(problems.slice(0, 5), [], `case ${i}: ${problems.length} problems`);
  }
});

// ---------------------------------------------------------------- the reader is not lenient (self-checks of the checker)
const MODULES = qrModules(SAMPLE);
const asLines = (rows) => rows.map((row) => `${row.map((c) => {
  const colour = (k, v) => (v.startsWith('256:') ? `\x1b[${k};5;${v.slice(4)}m` : `\x1b[${k};2;${v.replaceAll(',', ';')}m`);
  return `${colour(48, c.bg)}${c.fg ? colour(38, c.fg) : ''}${c.ch}`;
}).join('')}\x1b[0m`);

test('S201 checker self-check: the drawing of the rule passes the reader in all three glyph boxes at every blur', () => {
  for (const box of BOXES) assert.deepEqual(checkLines(asLines(oracleCells(MODULES)), MODULES, 2, box, { expectText: SAMPLE }), [], box);
});

test('S201 checker self-check: the drawing before v1.9.3 (black glyphs on white) FAILS the reader in the measured glyph box (a) and in (b), and the white line of 6 pixels is what it finds', () => {
  const a = checkLines(asLines(legacyCells(MODULES)), MODULES, 2, 'a');
  assert.ok(a.length > 0, 'fails in (a)');
  assert.ok(a.some((p) => /6 pixel rows of the other colour/.test(p)), 'the white line of 6 pixels between two text rows');
  assert.ok(a.some((p) => /finder/.test(p)), 'the finder patterns are not 1:1:3:1:1 either');
  assert.ok(checkLines(asLines(legacyCells(MODULES)), MODULES, 2, 'b').length > 0, 'fails in (b)');
  assert.deepEqual(checkLines(asLines(legacyCells(MODULES)), MODULES, 2, 'c'), [], 'an ideal terminal (c) reads it: that is why M9 did not see the fault');
});

test('S201 checker self-check: the upper half block on the colour of the lower half FAILS the reader in (a) and (b), as the decisions measured', () => {
  assert.ok(checkLines(asLines(upperHalfCells(MODULES)), MODULES, 2, 'a').length > 0);
  assert.ok(checkLines(asLines(upperHalfCells(MODULES)), MODULES, 2, 'b').length > 0);
  assert.deepEqual(checkLines(asLines(upperHalfCells(MODULES)), MODULES, 2, 'c'), []);
});

test('S201 checker self-check: a drawing with one wrong cell is found by the reader', () => {
  const rows = oracleCells(MODULES);
  const c = rows[10][20];
  rows[10][20] = { ch: ' ', bg: c.bg === '256:16' ? '256:231' : '256:16', fg: null };
  const p = checkLines(asLines(rows), MODULES, 2, 'c', { expectText: SAMPLE });
  assert.ok(p.length > 0);
});
