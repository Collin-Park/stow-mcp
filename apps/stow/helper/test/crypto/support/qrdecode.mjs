// An independent QR code decoder for clean matrices (versions 1 to 6, byte mode, any mask), written from the QR standard
// (ISO/IEC 18004), not from the encoder: format information with BCH check, function-pattern map, zig-zag read, unmasking,
// block de-interleave, Reed-Solomon syndrome check (all syndromes must be zero), byte-mode parse.
// Also a reader for the terminal rendering of src/qr.mjs (lower half blocks on 256-colour backgrounds, S201).
import { Screen } from '../../pairing/support/screen.mjs';

const EC_L = 1; // format-information code of level L
// [data codewords per block list], ec codewords per block, for level L
const L_TABLE = {
  1: { ec: 7, blocks: [19] },
  2: { ec: 10, blocks: [34] },
  3: { ec: 15, blocks: [55] },
  4: { ec: 20, blocks: [80] },
  5: { ec: 26, blocks: [108] },
  6: { ec: 18, blocks: [68, 68] },
};
const ALIGN = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34] };

const EXP = new Array(512), LOG = new Array(256);
{ let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; }
const gmul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

function bch15(data5) { let v = data5 << 10; for (let i = 14; i >= 10; i--) if ((v >> i) & 1) v ^= 0x537 << (i - 10); return v & 0x3ff; }

function functionMap(n, version) {
  const f = Array.from({ length: n }, () => new Array(n).fill(false));
  const mark = (x0, y0, w, h) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) if (x >= 0 && y >= 0 && x < n && y < n) f[y][x] = true; };
  mark(0, 0, 9, 9); mark(n - 8, 0, 8, 9); mark(0, n - 8, 9, 8); // finders, separators, format areas
  mark(6, 0, 1, n); mark(0, 6, n, 1); // timing
  const pos = ALIGN[version];
  for (const cy of pos) for (const cx of pos) {
    if ((cx === 6 && cy === 6) || (cx === 6 && cy === pos[pos.length - 1]) || (cy === 6 && cx === pos[pos.length - 1])) continue;
    mark(cx - 2, cy - 2, 5, 5);
  }
  f[n - 8][8] = true; // dark module
  return f;
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x, y) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0, (x, y) => ((((x + y) % 2) + ((x * y) % 3)) % 2) === 0,
];

/** @param {boolean[][]} m modules, true = dark, no quiet zone. Returns { version, level, mask, text, bytes } or throws. */
export function decodeQr(m) {
  const n = m.length;
  if (!m.every((r) => r.length === n)) throw new Error('matrix is not square');
  const version = (n - 17) / 4;
  if (!Number.isInteger(version) || version < 1 || version > 6) throw new Error(`unsupported size ${n}`);
  const bit = (x, y) => (m[y][x] ? 1 : 0);
  // format information, first copy
  let f1 = 0;
  for (let i = 0; i <= 5; i++) f1 |= bit(8, i) << i;
  f1 |= bit(8, 7) << 6; f1 |= bit(8, 8) << 7; f1 |= bit(7, 8) << 8;
  for (let i = 9; i <= 14; i++) f1 |= bit(14 - i, 8) << i;
  let f2 = 0;
  for (let i = 0; i <= 7; i++) f2 |= bit(n - 1 - i, 8) << i;
  for (let i = 8; i <= 14; i++) f2 |= bit(8, n - 15 + i) << i;
  if (f1 !== f2) throw new Error('the two copies of the format information differ');
  const fmt = f1 ^ 0x5412;
  if (bch15(fmt >> 10) !== (fmt & 0x3ff)) throw new Error('format information fails its BCH check');
  const level = (fmt >> 13) & 3, mask = (fmt >> 10) & 7;
  if (level !== EC_L) throw new Error(`error correction level code ${level} is not L`);
  if (!m[n - 8][8]) throw new Error('dark module missing');
  const fn = functionMap(n, version);
  // read bits in the zig-zag order
  const bits = [];
  let up = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let k = 0; k < n; k++) {
      const y = up ? n - 1 - k : k;
      for (let dx = 0; dx < 2; dx++) {
        const x = right - dx;
        if (fn[y][x]) continue;
        bits.push((bit(x, y) ^ (MASKS[mask](x, y) ? 1 : 0)));
      }
    }
    up = !up;
  }
  const t = L_TABLE[version];
  const dataTotal = t.blocks.reduce((a, b) => a + b, 0);
  const total = dataTotal + t.ec * t.blocks.length;
  if (bits.length < total * 8) throw new Error(`only ${bits.length} bits for ${total} codewords`);
  const cw = [];
  for (let i = 0; i < total; i++) { let v = 0; for (let j = 0; j < 8; j++) v = (v << 1) | bits[i * 8 + j]; cw.push(v); }
  // de-interleave
  const blocks = t.blocks.map((d) => ({ data: new Array(d), ec: new Array(t.ec) }));
  let o = 0;
  const maxData = Math.max(...t.blocks);
  for (let i = 0; i < maxData; i++) for (const b of blocks) if (i < b.data.length) b.data[i] = cw[o++];
  for (let i = 0; i < t.ec; i++) for (const b of blocks) b.ec[i] = cw[o++];
  // Reed-Solomon: all syndromes of data+ec must be zero
  for (const [bi, b] of blocks.entries()) {
    const all = [...b.data, ...b.ec];
    for (let r = 0; r < t.ec; r++) {
      let acc = 0;
      for (const c of all) acc = gmul(acc, EXP[r]) ^ c;
      if (acc !== 0) throw new Error(`Reed-Solomon syndrome ${r} of block ${bi} is not zero`);
    }
  }
  const data = blocks.flatMap((b) => b.data);
  let pos = 0;
  const take = (k) => { let v = 0; for (let i = 0; i < k; i++) { const byte = data[(pos + i) >> 3]; v = (v << 1) | ((byte >> (7 - ((pos + i) & 7))) & 1); } pos += k; return v; };
  const mode = take(4);
  if (mode !== 0b0100) throw new Error(`mode ${mode.toString(2)} is not byte mode`);
  const count = take(8);
  const out = Buffer.alloc(count);
  for (let i = 0; i < count; i++) out[i] = take(8);
  return { version, level: 'L', mask, text: out.toString('utf8'), bytes: out };
}

/**
 * Parse the terminal rendering of renderQr (S201, v1.9.3): returns { modules (with margin, true = dark), width, height, problems[] }.
 * The rule: every cell sets its background; a blank cell is one colour (its background); a cell whose halves differ is the lower half block
 * with the colour of the upper half as its background and the colour of the lower half as its foreground; the colours are the 256-colour
 * codes 16 (black) and 231 (white); each line ends with a reset. The reader is the terminal model of the S197 checks.
 */
export function parseRendering(lines) {
  const problems = [];
  const rows = [];
  let width = null;
  const dark = (colour) => (colour === '256:16' ? true : colour === '256:231' ? false : null);
  for (const [li, line] of lines.entries()) {
    for (const m of line.matchAll(/\x1b\[([0-9;]*)m/g)) {
      if (!/^(0|(?:(?:38|48);5;(?:16|231))(?:;(?:38|48);5;(?:16|231))*)$/.test(m[1])) problems.push(`line ${li}: the colour code ESC[${m[1]}m is not one of 0, 38;5;16, 38;5;231, 48;5;16, 48;5;231`);
    }
    if (!/\x1b\[0m$/.test(line)) problems.push(`line ${li}: does not end with a reset`);
    const plain = line.replace(/\x1b\[[0-9;]*m/g, '');
    if (/[^ \u2584]/.test(plain)) problems.push(`line ${li}: characters other than a blank and the lower half block`);
    const cellCount = [...plain].length;
    if (width === null) width = cellCount; else if (width !== cellCount) problems.push(`line ${li}: width ${cellCount} differs from ${width}`);
    const scr = new Screen(1, Math.max(1, cellCount));
    scr.write(line);
    if (scr.unknown.length) problems.push(`line ${li}: ${scr.unknown.join(', ')}`);
    const top = [], bottom = [];
    for (let c = 0; c < cellCount; c++) {
      const cell = scr.cell(0, c);
      const bg = dark(cell.bg);
      if (bg === null) { problems.push(`line ${li} column ${c}: the cell does not set a black or white background`); top.push(false); bottom.push(false); continue; }
      if (cell.ch === '\u2584') {
        const fg = dark(cell.fg);
        if (fg === null) { problems.push(`line ${li} column ${c}: the lower half block does not set a black or white foreground`); bottom.push(false); } else bottom.push(fg);
        top.push(bg);
      } else { top.push(bg); bottom.push(bg); }
    }
    rows.push(top, bottom);
  }
  return { modules: rows, width: width ?? 0, height: rows.length, problems };
}
