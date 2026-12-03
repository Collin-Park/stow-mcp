// A small terminal screen model for the checkers of S197 and S198 (v1.9.2). It reads the bytes that the helper writes to stdout and keeps
// what a person would see: a grid of cells, the cursor, the colours, and how many times the window scrolled.
//
// Why it works: the claim "the code stays on the screen" is about what a real terminal does with the bytes, so the model follows the
// rules that matter for it: a line feed moves down (and, as on a real tty with ONLCR, back to column 0), the last row scrolls, a character
// written in the last column does not wrap until the next character arrives (the "pending wrap": a 41-column code in a 41-column window
// does not make a blank row), and the cursor moves and erases that an in-place rewrite needs. Any escape sequence the model does not know
// is recorded in `unknown` and the tests require it to be empty, so a trick that this model cannot judge fails instead of passing.
import { EventEmitter } from 'node:events';

const blank = () => ({ ch: ' ', fg: null, bg: null, rev: false });

export class Screen {
  /** @param {number} rows @param {number} cols @param {{ onlcr?: boolean }} [o] */
  constructor(rows, cols, { onlcr = true } = {}) {
    this.rows = rows; this.cols = cols; this.onlcr = onlcr;
    this.grid = Array.from({ length: rows }, () => Array.from({ length: cols }, blank));
    this.r = 0; this.c = 0; this.wrapPending = false;
    this.fg = null; this.bg = null; this.rev = false;
    this.saved = { r: 0, c: 0 };
    this.scrolls = 0;
    this.unknown = [];
    this.written = 0;
    this._state = 'ground'; this._buf = '';
  }

  get cursor() { return { r: this.r, c: this.c }; }

  resize(rows, cols) {
    for (const row of this.grid) { while (row.length < cols) row.push(blank()); row.length = cols; }
    while (this.grid.length < rows) this.grid.push(Array.from({ length: cols }, blank));
    while (this.grid.length > rows) { this.grid.shift(); this.scrolls++; this.r = Math.max(0, this.r - 1); }
    this.rows = rows; this.cols = cols;
    this.r = Math.min(this.r, rows - 1); this.c = Math.min(this.c, cols - 1);
  }

  _scroll() {
    this.grid.shift();
    this.grid.push(Array.from({ length: this.cols }, blank));
    this.scrolls++;
  }

  _lineFeed() {
    this.wrapPending = false;
    if (this.r === this.rows - 1) this._scroll(); else this.r++;
    if (this.onlcr) this.c = 0;
  }

  _put(ch) {
    if (this.wrapPending) { this.c = 0; this._lineFeed(); this.c = 0; }
    this.grid[this.r][this.c] = { ch, fg: this.fg, bg: this.bg, rev: this.rev };
    if (this.c === this.cols - 1) this.wrapPending = true; else this.c++;
  }

  /** @param {string | Uint8Array} chunk */
  write(chunk) {
    const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    this.written += text.length;
    for (const ch of text) this._char(ch);
  }

  _char(ch) {
    const code = ch.codePointAt(0);
    switch (this._state) {
      case 'esc':
        if (ch === '[') { this._state = 'csi'; this._buf = ''; return; }
        if (ch === ']') { this._state = 'osc'; this._buf = ''; return; }
        this._state = 'ground';
        if (ch === '7') { this.saved = { r: this.r, c: this.c }; return; }
        if (ch === '8') { this.r = this.saved.r; this.c = this.saved.c; this.wrapPending = false; return; }
        if (ch === 'M') { if (this.r > 0) this.r--; this.wrapPending = false; return; }
        this.unknown.push(`ESC ${ch}`);
        return;
      case 'csi':
        if ((code >= 0x30 && code <= 0x3f) || (code >= 0x20 && code <= 0x2f)) { this._buf += ch; return; }
        this._state = 'ground';
        this._csi(this._buf, ch);
        return;
      case 'osc':
        if (code === 0x07) { this.unknown.push(`OSC ${this._buf}`); this._state = 'ground'; return; }
        this._buf += ch;
        return;
      default:
    }
    if (code === 0x1b) { this._state = 'esc'; return; }
    if (ch === '\n') { this._lineFeed(); return; }
    if (ch === '\r') { this.c = 0; this.wrapPending = false; return; }
    if (ch === '\b') { this.c = Math.max(0, this.c - 1); this.wrapPending = false; return; }
    if (ch === '\t') { this.c = Math.min(this.cols - 1, (Math.floor(this.c / 8) + 1) * 8); this.wrapPending = false; return; }
    if (code === 0x07) return;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) { this.unknown.push(`C0/C1 U+${code.toString(16)}`); return; }
    this._put(ch);
  }

  _csi(paramText, final) {
    const priv = paramText.startsWith('?');
    const nums = paramText.replace(/^[?]/, '').split(';').map((x) => (x === '' ? null : Number(x)));
    const n1 = nums[0] ?? 1;
    const clampR = (r) => Math.max(0, Math.min(this.rows - 1, r));
    const clampC = (c) => Math.max(0, Math.min(this.cols - 1, c));
    if (priv) {
      if (final === 'h' || final === 'l') return; // modes such as the cursor shape: no effect on the cells
      this.unknown.push(`CSI ?${paramText.slice(1)}${final}`);
      return;
    }
    switch (final) {
      case 'm': this._sgr(nums); return;
      case 'A': this.r = clampR(this.r - Math.max(1, n1)); this.wrapPending = false; return;
      case 'B': this.r = clampR(this.r + Math.max(1, n1)); this.wrapPending = false; return;
      case 'C': this.c = clampC(this.c + Math.max(1, n1)); this.wrapPending = false; return;
      case 'D': this.c = clampC(this.c - Math.max(1, n1)); this.wrapPending = false; return;
      case 'E': this.r = clampR(this.r + Math.max(1, n1)); this.c = 0; this.wrapPending = false; return;
      case 'F': this.r = clampR(this.r - Math.max(1, n1)); this.c = 0; this.wrapPending = false; return;
      case 'G': this.c = clampC(Math.max(1, n1) - 1); this.wrapPending = false; return;
      case 'd': this.r = clampR(Math.max(1, n1) - 1); this.wrapPending = false; return;
      case 'H': case 'f': this.r = clampR((nums[0] ?? 1) - 1); this.c = clampC((nums[1] ?? 1) - 1); this.wrapPending = false; return;
      case 'K': {
        const mode = nums[0] ?? 0;
        const [from, to] = mode === 0 ? [this.c, this.cols] : mode === 1 ? [0, this.c + 1] : [0, this.cols];
        for (let x = from; x < to; x++) this.grid[this.r][x] = blank();
        return;
      }
      case 'J': {
        const mode = nums[0] ?? 0;
        if (mode === 0) { for (let x = this.c; x < this.cols; x++) this.grid[this.r][x] = blank(); for (let y = this.r + 1; y < this.rows; y++) this.grid[y] = Array.from({ length: this.cols }, blank); } else if (mode === 1) { for (let y = 0; y < this.r; y++) this.grid[y] = Array.from({ length: this.cols }, blank); for (let x = 0; x <= this.c; x++) this.grid[this.r][x] = blank(); } else for (let y = 0; y < this.rows; y++) this.grid[y] = Array.from({ length: this.cols }, blank);
        return;
      }
      case 'S': for (let i = 0; i < Math.max(1, n1); i++) this._scroll(); return;
      case 'T': for (let i = 0; i < Math.max(1, n1); i++) { this.grid.pop(); this.grid.unshift(Array.from({ length: this.cols }, blank)); } return;
      case 'L': for (let i = 0; i < Math.max(1, n1); i++) { this.grid.splice(this.rows - 1, 1); this.grid.splice(this.r, 0, Array.from({ length: this.cols }, blank)); } return;
      case 'M': for (let i = 0; i < Math.max(1, n1); i++) { this.grid.splice(this.r, 1); this.grid.push(Array.from({ length: this.cols }, blank)); } return;
      case 'P': { const row = this.grid[this.r]; row.splice(this.c, Math.max(1, n1)); while (row.length < this.cols) row.push(blank()); return; }
      case '@': { const row = this.grid[this.r]; row.splice(this.c, 0, ...Array.from({ length: Math.max(1, n1) }, blank)); row.length = this.cols; return; }
      case 'X': for (let x = this.c; x < Math.min(this.cols, this.c + Math.max(1, n1)); x++) this.grid[this.r][x] = blank(); return;
      case 's': this.saved = { r: this.r, c: this.c }; return;
      case 'u': this.r = this.saved.r; this.c = this.saved.c; this.wrapPending = false; return;
      default: this.unknown.push(`CSI ${paramText}${final}`);
    }
  }

  _sgr(nums) {
    const list = nums.length === 0 ? [0] : nums.map((x) => x ?? 0);
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      if (v === 0) { this.fg = null; this.bg = null; this.rev = false; } else if (v === 39) this.fg = null; else if (v === 49) this.bg = null; else if (v === 7) this.rev = true; else if (v === 27) this.rev = false;
      else if ((v === 38 || v === 48) && list[i + 1] === 5) {
        // 256-colour index (v1.9.3, S201): kept as '256:<n>', so a check can tell it from a 24-bit colour ('r,g,b') and from a theme colour
        const colour = `256:${list[i + 2]}`;
        if (v === 38) this.fg = colour; else this.bg = colour;
        i += 2;
      } else if ((v === 38 || v === 48) && list[i + 1] === 2) {
        const colour = `${list[i + 2]},${list[i + 3]},${list[i + 4]}`;
        if (v === 38) this.fg = colour; else this.bg = colour;
        i += 4;
      } else if (v === 1 || v === 2 || v === 22 || v === 4 || v === 24) { /* weight and underline: no effect on what the checks read */ } else this.unknown.push(`SGR ${v}`);
    }
  }

  cell(r, c) { return this.grid[r][c]; }
  /** the characters of a row, not trimmed, `width` cells (default all) */
  rowChars(r, width = this.cols) { return this.grid[r].slice(0, width).map((x) => x.ch).join(''); }
  /** every row as text without trailing spaces */
  lines() { return this.grid.map((row) => row.map((x) => x.ch).join('').replace(/ +$/, '')); }
}

/**
 * A stdout for `runConnect`: it feeds the screen model and the test's own capture (`sink`, the array behind `env.text()`), and it is an
 * EventEmitter that emits 'resize' like `process.stdout` does. `rows` and `columns` are what a program that asks for the window size is told.
 */
export class ScreenStdout extends EventEmitter {
  /** @param {string[]} sink @param {{ rows?: number, columns?: number, screenRows?: number, screenCols?: number, isTTY?: boolean }} o */
  constructor(sink, { rows, columns, screenRows = rows ?? 24, screenCols = columns ?? 80, isTTY = true } = {}) {
    super();
    this.sink = sink;
    this.screen = new Screen(screenRows, screenCols);
    this.isTTY = isTTY;
    this.rows = rows; this.columns = columns;
  }

  write(chunk) {
    this.sink.push(String(chunk));
    this.screen.write(String(chunk));
    return true;
  }

  /** the window changes: the model and the numbers that a program reads change; the event is sent unless `event` is false (a terminal that never sends it) */
  setSize(rows, columns, { event = true, model = true } = {}) {
    this.rows = rows; this.columns = columns;
    if (model) this.screen.resize(rows ?? 24, columns ?? 80);
    if (event) this.emit('resize');
  }
}
