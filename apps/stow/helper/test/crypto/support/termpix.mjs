// A terminal model that draws pixels, and a reader for them (v1.9.3, S201). No dependency.
//
// Why it exists: the QR check M9 (50 of 50 decoded) read an ideal matrix, so it could not see what a real terminal does to the drawing.
// Measured on 2026-12-01 in macOS Terminal (profile "Basic"), 2x pixels: a cell is 14 x 28 pixels and the ink of a block glyph covers only
// the pixel rows 5 to 26 of the 28 (rows 0..4 and row 27 show the background), so black glyphs on a white background leave a white line of
// 6 pixels between two text rows, and the phone (ML Kit) cannot find the finder patterns. This file turns the lines that `renderQr` returns
// into the pixels such a terminal shows and reads them the way a camera reader does:
//   1. the terminal: cells (character, foreground, background) come from the screen model (`Screen`, the same one as the S197 checks);
//      every cell is painted with its background over the whole 14 x 28 pixels; the ink of `▄` (lower half block) is the lower half of the
//      glyph box, `▀` the upper half, `█` the whole box; the ink has the foreground colour. The glyph box is a parameter: (a) rows [5, 27)
//      (measured), (b) [8, 28), (c) [0, 28) (an ideal terminal). Rows are counted from the top of the cell, the end is excluded.
//   2. the camera: a Gaussian blur of sigma 0 (sharp), 2 or 4 pixels, then the threshold at half of white.
//   3. the reader: (i) the three finder patterns must show the run lengths 1:1:3:1:1 across their centre, horizontally and vertically, with
//      the tolerance of ZXing (a run may be off by half a module; the centre run by one and a half) after runs shorter than 3 pixels (what a
//      camera does not resolve) are merged into their neighbours; (ii) every module is sampled at its centre and the independent decoder of
//      `qrdecode.mjs` must read the payload from the sampled matrix.
// Besides the reader there are two geometric rules, measured on the sharp image: the share of each module's area that has the right colour
// is at least 60 percent, and between two modules of the same colour one above the other no run of the other colour is longer than 2 pixels.
import { Screen } from '../../pairing/support/screen.mjs';
import { decodeQr } from './qrdecode.mjs';

export const CELL_W = 14;
export const CELL_H = 28;
export const MODULE = 14; // a module is one cell wide and half a cell high: 14 x 14 pixels
/** the glyph boxes: rows [from, to) of the 28 pixel rows of a cell */
export const GLYPH_BOXES = { a: [5, 27], b: [8, 28], c: [0, 28] };
export const SIGMAS = [0, 2, 4];

/** the cells of lines as a terminal shows them: `{ rows, cols, cells[r][c] = { ch, fg, bg }, unknown[] }` */
export function cellsOfLines(lines) {
  const cols = Math.max(0, ...lines.map((l) => [...l.replace(/\x1b\[[0-9;]*m/g, '')].length));
  const scr = new Screen(lines.length, cols);
  lines.forEach((l, i) => scr.write(i < lines.length - 1 ? `${l}\n` : l));
  const cells = scr.grid.map((row) => row.map((x) => ({ ch: x.ch, fg: x.fg, bg: x.bg })));
  return { rows: lines.length, cols, cells, unknown: scr.unknown, scrolls: scr.scrolls };
}

const LUM = { '256:16': 0, '256:231': 255, '0,0,0': 0, '255,255,255': 255 };
/** 0 (black) or 255 (white) of a colour of the model; throws for a colour that is not black or white (or not set) */
export function luminance(colour) {
  if (colour === null || colour === undefined) throw new Error('a cell without a colour has no pixels in this model (the terminal theme would decide)');
  if (!(colour in LUM)) throw new Error(`colour ${colour} is not black or white`);
  return LUM[colour];
}

/** the lines of a drawing: modules (true = dark) with a margin, as `{ lines, rows, cols }` of text for each of the three drawings below */
const frame = (modules, margin) => {
  const size = modules.length + 2 * margin;
  const dark = (y, x) => modules[y - margin]?.[x - margin] === true;
  return { size, dark };
};

/** a drawing from the rule S201: the cells that a correct `renderQr` makes, as `{ ch, bg, fg }` (fg is null for a blank) */
export function oracleCells(modules, margin = 2) {
  const { size, dark } = frame(modules, margin);
  const code = (d) => (d ? '256:16' : '256:231');
  const rows = [];
  for (let y = 0; y < size; y += 2) {
    const row = [];
    for (let x = 0; x < size; x++) {
      const up = dark(y, x), low = dark(y + 1, x);
      row.push(up === low ? { ch: ' ', bg: code(up), fg: null } : { ch: '▄', bg: code(up), fg: code(low) });
    }
    rows.push(row);
  }
  return rows;
}

/** the cells of the OLD drawing (before v1.9.3: black glyphs on a white background): for the self-check of this reader */
export function legacyCells(modules, margin = 2) {
  const { size, dark } = frame(modules, margin);
  const rows = [];
  for (let y = 0; y < size; y += 2) {
    const row = [];
    for (let x = 0; x < size; x++) {
      const up = dark(y, x), low = dark(y + 1, x);
      row.push({ ch: up ? (low ? '█' : '▀') : (low ? '▄' : ' '), fg: '0,0,0', bg: '255,255,255' });
    }
    rows.push(row);
  }
  return rows;
}

/** a rejected variant of the new drawing: the upper half block on the colour of the lower half (the simulation of the decisions: it fails) */
export function upperHalfCells(modules, margin = 2) {
  const { size, dark } = frame(modules, margin);
  const code = (d) => (d ? '256:16' : '256:231');
  const rows = [];
  for (let y = 0; y < size; y += 2) {
    const row = [];
    for (let x = 0; x < size; x++) {
      const up = dark(y, x), low = dark(y + 1, x);
      row.push(up === low ? { ch: ' ', bg: code(up), fg: null } : { ch: '▀', bg: code(low), fg: code(up) });
    }
    rows.push(row);
  }
  return rows;
}

/** the pixels (luminance 0..255) of a grid of cells in a terminal whose glyph box is `box`; `{ width, height, lum }` */
export function renderPixels(cells, box, { cellW = CELL_W, cellH = CELL_H } = {}) {
  const rows = cells.length, cols = cells[0]?.length ?? 0;
  const width = cols * cellW, height = rows * cellH;
  const lum = new Float32Array(width * height);
  const [g0, g1] = box;
  const mid = g0 + (g1 - g0) / 2;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cell = cells[r][c];
      const bg = luminance(cell.bg);
      let ink = null;
      if (cell.ch === '▄') ink = [mid, g1]; else if (cell.ch === '▀') ink = [g0, mid]; else if (cell.ch === '█') ink = [g0, g1]; else if (cell.ch !== ' ') throw new Error(`character ${JSON.stringify(cell.ch)} is not drawn by this model`);
      const fg = ink ? luminance(cell.fg) : bg;
      for (let y = 0; y < cellH; y++) {
        const v = ink && y >= ink[0] && y < ink[1] ? fg : bg;
        const o = (r * cellH + y) * width + c * cellW;
        for (let x = 0; x < cellW; x++) lum[o + x] = v;
      }
    }
  }
  return { width, height, lum };
}

/** Gaussian blur (separable, edges clamped) */
export function blur(img, sigma) {
  if (sigma <= 0) return img;
  const radius = Math.ceil(3 * sigma);
  const k = [];
  let sum = 0;
  for (let i = -radius; i <= radius; i++) { const v = Math.exp(-(i * i) / (2 * sigma * sigma)); k.push(v); sum += v; }
  for (let i = 0; i < k.length; i++) k[i] /= sum;
  const { width, height } = img;
  const tmp = new Float32Array(width * height);
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let a = 0;
    for (let i = -radius; i <= radius; i++) a += k[i + radius] * img.lum[y * width + Math.min(width - 1, Math.max(0, x + i))];
    tmp[y * width + x] = a;
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let a = 0;
    for (let i = -radius; i <= radius; i++) a += k[i + radius] * tmp[Math.min(height - 1, Math.max(0, y + i)) * width + x];
    out[y * width + x] = a;
  }
  return { width, height, lum: out };
}

const isDark = (img, x, y) => img.lum[y * img.width + x] < 128;

/** run lengths of a line of booleans: `[{ dark, n }]` */
function runsOf(values) {
  const runs = [];
  for (const v of values) { if (runs.length && runs[runs.length - 1].dark === v) runs[runs.length - 1].n++; else runs.push({ dark: v, n: 1 }); }
  return runs;
}

/** merge the runs shorter than `min` pixels into the longer neighbour (a camera does not resolve them) */
export function despeckle(runs, min = 3) {
  let r = runs.map((x) => ({ ...x }));
  for (;;) {
    const i = r.findIndex((x) => x.n < min);
    if (i < 0 || r.length === 1) break;
    const left = r[i - 1], right = r[i + 1];
    // the short run takes the colour of its neighbours: both neighbours have the other colour, so they and the short run become one run
    if (left && right) { left.n += r[i].n + right.n; r.splice(i, 2); } else if (left) { left.n += r[i].n; r.splice(i, 1); } else { right.n += r[i].n; r.splice(i, 1); }
  }
  return r;
}

/** ZXing: the five runs dark, light, dark (3 wide), light, dark within half a module (the centre one within one and a half) */
export function finderRatioOk(five) {
  if (five.length !== 5) return false;
  const total = five.reduce((a, b) => a + b, 0);
  const m = total / 7, v = m / 2;
  return [0, 1, 3, 4].every((i) => Math.abs(m - five[i]) < v) && Math.abs(3 * m - five[2]) < 3 * v;
}

/**
 * the run lengths across the centre of a finder pattern whose top-left module is (mx, my) in the grid of modules; `axis` is 'h' or 'v'.
 * Returns `{ ok, runs }`; the line is cut one module before and one module after the pattern (the separator and the margin are light).
 */
export function finderProfile(img, mx, my, axis) {
  const values = [];
  if (axis === 'v') {
    const x = (mx + 3) * MODULE + MODULE / 2;
    for (let y = (my - 1) * MODULE; y < (my + 8) * MODULE; y++) values.push(isDark(img, x, y));
  } else {
    const y = (my + 3) * MODULE + MODULE / 2;
    for (let x = (mx - 1) * MODULE; x < (mx + 8) * MODULE; x++) values.push(isDark(img, x, y));
  }
  const runs = despeckle(runsOf(values));
  const dark = runs.filter((r) => r.dark);
  // light, dark, light, dark, light, dark, light: the seven runs of a finder in a light surround
  const shape = runs.map((r) => (r.dark ? 'D' : 'L')).join('');
  if (shape !== 'LDLDLDL') return { ok: false, runs: runs.map((r) => r.n), reason: `shape ${shape}` };
  const five = runs.slice(1, 6).map((r) => r.n);
  void dark;
  return { ok: finderRatioOk(five), runs: runs.map((r) => r.n), reason: 'ratio 1:1:3:1:1' };
}

/** where the three finder patterns are, in modules of the grid with margin */
export const finderOrigins = (n, margin = 2) => [[margin, margin], [margin + n - 7, margin], [margin, margin + n - 7]];

/** what a camera reader does with the pixels: the finder profiles, the module samples and the decoder. Returns `{ problems[], text }` */
export function readPixels(img, n, margin = 2) {
  const problems = [];
  for (const [mx, my] of finderOrigins(n, margin)) {
    for (const axis of ['h', 'v']) {
      const p = finderProfile(img, mx, my, axis);
      if (!p.ok) problems.push(`finder at module (${mx}, ${my}), ${axis === 'h' ? 'across' : 'down'}: ${p.reason}, runs ${p.runs.join(',')}`);
    }
  }
  const matrix = [];
  for (let y = 0; y < n; y++) {
    const row = [];
    for (let x = 0; x < n; x++) row.push(isDark(img, (margin + x) * MODULE + MODULE / 2, (margin + y) * MODULE + MODULE / 2));
    matrix.push(row);
  }
  let text = null;
  try { text = decodeQr(matrix).text; } catch (e) { problems.push(`the decoder: ${e.message}`); }
  return { problems, text };
}

/**
 * The two geometric rules on a sharp image. `modules` is the full grid with margin (true = dark).
 * Returns `{ problems[], minShare, maxGap }`.
 */
export function geometry(img, grid) {
  const problems = [];
  let minShare = 1, maxGap = 0;
  const h = grid.length, w = grid[0].length;
  for (let my = 0; my < h; my++) for (let mx = 0; mx < w; mx++) {
    let right = 0;
    for (let y = my * MODULE; y < (my + 1) * MODULE; y++) for (let x = mx * MODULE; x < (mx + 1) * MODULE; x++) if (isDark(img, x, y) === grid[my][mx]) right++;
    const share = right / (MODULE * MODULE);
    if (share < minShare) minShare = share;
    if (share < 0.6) problems.push(`module (${mx}, ${my}): only ${(share * 100).toFixed(0)} percent of its area has the right colour`);
  }
  for (let my = 0; my + 1 < h; my++) for (let mx = 0; mx < w; mx++) {
    if (grid[my][mx] !== grid[my + 1][mx]) continue;
    const x = mx * MODULE + MODULE / 2;
    let run = 0, longest = 0;
    for (let y = my * MODULE + MODULE / 2; y <= (my + 1) * MODULE + MODULE / 2; y++) {
      if (isDark(img, x, y) !== grid[my][mx]) { run++; if (run > longest) longest = run; } else run = 0;
    }
    if (longest > maxGap) maxGap = longest;
    if (longest > 2) problems.push(`modules (${mx}, ${my}) and (${mx}, ${my + 1}) have the same colour but ${longest} pixel rows of the other colour stand between them`);
  }
  return { problems, minShare, maxGap };
}

/** the whole check of lines for one glyph box: the two geometric rules (sharp) and the reader at every sigma. `grid` is the full module grid with margin */
export function checkLines(lines, modules, margin, boxName, { sigmas = SIGMAS, expectText = null } = {}) {
  const { cells, unknown } = cellsOfLines(lines);
  const problems = unknown.map((u) => `the terminal model did not understand ${u}`);
  const sharp = renderPixels(cells, GLYPH_BOXES[boxName]);
  const { size, dark } = frame(modules, margin);
  const grid = Array.from({ length: cells.length * 2 }, (_, y) => Array.from({ length: size }, (_, x) => dark(y, x)));
  problems.push(...geometry(sharp, grid).problems.map((p) => `[${boxName}] ${p}`));
  for (const s of sigmas) {
    const r = readPixels(blur(sharp, s), modules.length, margin);
    problems.push(...r.problems.map((p) => `[${boxName}, blur ${s}] ${p}`));
    if (expectText !== null && r.text !== null && r.text !== expectText) problems.push(`[${boxName}, blur ${s}] the decoder read another text`);
  }
  return problems;
}
