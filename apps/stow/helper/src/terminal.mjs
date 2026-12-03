// @ts-check
// Terminal: the ONLY reader of stdin (api-link-v1 section 6.2, S32).
import { StowError } from './errors.mjs';

/** @typedef {import('./cli.mjs').Deps} Deps */
/** @typedef {{ type: 'line', text: string } | { type: 'key', key: 'p' } | { type: 'interrupt' } | { type: 'eof' }} TerminalEvent */

// C0 (except TAB and LF), DEL and C1: a peer string can never move the cursor, set a title or start a link
const CONTROLS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

const QR_COLOURS = '(?:38;5;16|48;5;16|38;5;231|48;5;231)';
const QR_SGR = `\\x1b\\[(?:0|${QR_COLOURS}(?:;${QR_COLOURS})*)m`;
const QR_LINE = new RegExp(`^(?:${QR_SGR}|[▄ ])*$`);

const LF = Buffer.from([0x0a]);
const KEY_CTRL_C = 0x03;
const KEY_CTRL_D = 0x04;
const KEY_BACKSPACE = 0x08;
const KEY_DELETE = 0x7f;
const KEY_ESCAPE = 0x1b;

/**
 * S173, S174: lets the process end when a command has said its last word. `return()` of a stream iterator waits for the
 * read that is pending, so the stream itself is paused and destroyed (a fake stdin has neither and is left alone).
 * @param {unknown} stdin
 * @returns {void}
 */
export function releaseStdin(stdin) {
  const stream = /** @type {{ pause?: () => unknown, destroy?: () => unknown }} */ (stdin);
  try {
    stream.pause?.();
    stream.destroy?.();
  } catch {
    // a stdin that cannot be released is left to the process end
  }
}

/** @param {string} text @returns {string} */
const stripControls = (text) => String(text).replace(CONTROLS, '');

export class Terminal {
  #deps;
  #started = false;
  #closed = false;
  #eof = false;
  /** @type {AsyncIterator<Uint8Array> | null} */ #reader = null;
  #decoder = new TextDecoder('utf-8');
  /** the half-typed or half-received line */
  #buffer = '';
  #lastWasCr = false;
  #escapeState = 0; // raw mode: 0 plain, 1 after ESC, 2 inside a CSI sequence, 3 after ESC O (one more byte)
  /** the owner pressed Ctrl-C or Ctrl-D at a question: the next questions are answered at once with an empty answer (S175) */
  #interrupted = false;
  /** streams whose pipe is closed (EPIPE): later writes to them are dropped (S179) */
  #broken = new Set();
  /** S197: the last line written to stdout (the key line under the QR) has no line end; the next write starts a row of its own */
  #blockOpen = false;
  /** @type {TerminalEvent[]} */ #queue = [];
  /** @type {((r: IteratorResult<TerminalEvent>) => void)[]} */ #waiters = [];
  /** @type {((line: string) => void)[]} */ #asks = [];

  /** @param {Pick<Deps, 'stdin' | 'stdout' | 'stderr' | 'isTTY'>} deps */
  constructor(deps) {
    this.#deps = deps;
    // S179: a closed pipe (`list | head`) is an error EVENT on the stream; without a listener it is an uncaught error.
    for (const stream of [deps.stdout, deps.stderr]) {
      const emitter = /** @type {{ on?: (name: string, cb: () => void) => unknown }} */ (stream);
      if (typeof emitter.on === 'function') emitter.on('error', () => { this.#broken.add(stream); });
    }
  }

  /** One write that never throws: a closed pipe drops it. @param {Deps['stdout']} stream @param {string | Uint8Array} chunk */
  #write(stream, chunk) {
    if (this.#broken.has(stream)) return;
    try {
      if (this.#blockOpen && stream === this.#deps.stdout) {
        this.#blockOpen = false;
        if (!(typeof chunk === 'string' && chunk.startsWith('\n'))) stream.write('\n'); // a chunk that starts with a line end ends the block itself
      }
      stream.write(chunk);
    } catch {
      this.#broken.add(stream);
    }
  }

  /** True while the last line on stdout has no line end (S197). @returns {boolean} */
  get blockOpen() {
    return this.#blockOpen;
  }

  /**
   * S197: text lines under the QR rows, joined by line ends; the LAST one gets no line end, so a window of exactly the needed rows does
   * not scroll. The next write to stdout starts on a row of its own. @param {string[]} lines @returns {void}
   */
  printOpen(lines) {
    this.#write(this.#deps.stdout, lines.map(stripControls).join('\n'));
    this.#blockOpen = lines.length > 0 && !this.#broken.has(this.#deps.stdout);
  }

  /** stdout, one line, "\n". @param {string} text @returns {void} */
  print(text) {
    this.#write(this.#deps.stdout, `${stripControls(text)}\n`);
  }

  /** Ends the open last line of stdout, if any. @returns {void} */
  #endOpenLine() {
    if (this.#blockOpen) this.#write(this.#deps.stdout, '\n');
  }

  /**
   * The ONLY unstripped path to stdout (api 6.2): the lines of a rendered QR (`renderQr(...).lines`). Every line may hold only the QR
   * characters blank and the lower half block `▄` and the SGR sequences `ESC [ 0 m`, `ESC [ 38;5;16 m`, `ESC [ 48;5;16 m`,
   * `ESC [ 38;5;231 m`, `ESC [ 48;5;231 m` (several may be joined as `ESC [ 48;5;16;38;5;231 m`). Any other character in any line:
   * `StowError('terminal_raw_refused')` and NOTHING is written (all or nothing). Writes each line and "\n". Called only by connect.mjs.
   * @param {string[]} lines @returns {void}
   */
  printRaw(lines) {
    if (!Array.isArray(lines) || !lines.every((line) => typeof line === 'string' && QR_LINE.test(line))) {
      throw new StowError('terminal_raw_refused', 'not a QR line');
    }
    this.#write(this.#deps.stdout, lines.map((line) => `${line}\n`).join(''));
  }

  /**
   * The stdout of `run`: one MCP line, the bytes as given plus one 0x0A, never stripped (they are JSON that the relay filter made or
   * the phone's own line, S53). Nothing else goes to stdout in `run`.
   * @param {Uint8Array} line @returns {void}
   */
  writeMcpLine(line) {
    this.#write(this.#deps.stdout, Buffer.concat([line, LF]));
  }

  /** stderr. @param {string} text @returns {void} */
  printErr(text) {
    this.#endOpenLine();
    this.#write(this.#deps.stderr, `${stripControls(text)}\n`);
  }

  /** Prints, resolves with the next full line (without line end). @param {string} question @returns {Promise<string>} */
  ask(question) {
    this.#write(this.#deps.stdout, stripControls(question));
    if (this.#interrupted) return Promise.resolve('');
    this.#start();
    return new Promise((resolve) => {
      if (this.#eof || this.#closed || this.#interrupted) resolve('');
      else this.#asks.push(resolve);
    });
  }

  /** @returns {AsyncIterable<TerminalEvent>} */
  events() {
    this.#start();
    return {
      [Symbol.asyncIterator]: () => ({
        next: () => {
          const event = this.#queue.shift();
          if (event !== undefined) return Promise.resolve({ value: event, done: false });
          if (this.#eof || this.#closed) return Promise.resolve({ value: undefined, done: true });
          return new Promise((resolve) => this.#waiters.push(resolve));
        },
        return: () => Promise.resolve({ value: undefined, done: true }),
      }),
    };
  }

  /** Leaves raw mode. @returns {void} */
  close() {
    if (this.#closed) return;
    this.#closed = true;
    this.#endOpenLine(); // the shell prompt starts on a row of its own
    this.#setRaw(false);
    for (const resolve of this.#waiters.splice(0)) resolve({ value: undefined, done: true });
    for (const resolve of this.#asks.splice(0)) resolve('');
    const reader = this.#reader;
    this.#reader = null;
    if (reader?.return) reader.return().catch(() => {});
    if (this.#started) releaseStdin(this.#deps.stdin);
  }

  /**
   * The owner is leaving (a signal): every waiting question gets an empty answer, and so does every later one (S175).
   * @returns {void}
   */
  interrupt() {
    this.#interrupted = true;
    this.#buffer = '';
    for (const resolve of this.#asks.splice(0)) resolve('');
  }

  // ---------------------------------------------------------------------------------------------- reading

  /** @param {boolean} on */
  #setRaw(on) {
    const stdin = /** @type {{ setRawMode?: (on: boolean) => unknown }} */ (this.#deps.stdin);
    if (typeof stdin.setRawMode === 'function') stdin.setRawMode(on);
  }

  get #raw() {
    return typeof (/** @type {{ setRawMode?: unknown }} */ (this.#deps.stdin)).setRawMode === 'function';
  }

  #start() {
    if (this.#started || this.#closed) return;
    this.#started = true;
    this.#setRaw(true);
    this.#reader = this.#deps.stdin[Symbol.asyncIterator]();
    void this.#pump(this.#reader);
  }

  /** @param {AsyncIterator<Uint8Array>} reader */
  async #pump(reader) {
    try {
      for (;;) {
        const step = await reader.next();
        if (step.done || this.#closed) break;
        this.#onChunk(step.value);
      }
    } catch {
      // a broken stdin ends like a closed one
    }
    if (!this.#closed) this.#onEof();
  }

  /** @param {Uint8Array | string} chunk */
  #onChunk(chunk) {
    const text = typeof chunk === 'string' ? chunk : this.#decoder.decode(chunk, { stream: true });
    if (this.#raw) this.#onRawText(text);
    else this.#onCookedText(text);
  }

  #onEof() {
    if (this.#eof) return;
    this.#eof = true;
    if (!this.#raw && this.#buffer !== '') this.#endLine(this.#takeCookedLine());
    this.#buffer = '';
    this.#push({ type: 'eof' });
    for (const resolve of this.#asks.splice(0)) resolve('');
    for (const resolve of this.#waiters.splice(0)) resolve({ value: undefined, done: true });
  }

  /** @param {string} text */
  #onCookedText(text) {
    this.#buffer += text;
    for (let lf = this.#buffer.indexOf('\n'); lf >= 0; lf = this.#buffer.indexOf('\n')) {
      let line = this.#buffer.slice(0, lf);
      this.#buffer = this.#buffer.slice(lf + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      this.#endLine(line);
    }
  }

  /** @returns {string} */
  #takeCookedLine() {
    const line = this.#buffer.endsWith('\r') ? this.#buffer.slice(0, -1) : this.#buffer;
    this.#buffer = '';
    return line;
  }

  /** @param {string} text */
  #onRawText(text) {
    for (const char of text) {
      const code = char.codePointAt(0) ?? 0;
      if (this.#escapeState === 1) { this.#escapeState = char === '[' ? 2 : char === 'O' ? 3 : 0; continue; }
      if (this.#escapeState === 2) { if (code >= 0x40 && code <= 0x7e) this.#escapeState = 0; continue; }
      if (this.#escapeState === 3) { this.#escapeState = 0; continue; } // F1 to F4 are ESC O P to ESC O S: one key, never typed text
      const afterCr = this.#lastWasCr;
      this.#lastWasCr = false;
      if (code === KEY_ESCAPE) { this.#escapeState = 1; continue; }
      if (code === KEY_CTRL_C || code === KEY_CTRL_D) {
        this.#buffer = '';
        if (this.#asks.length > 0) {
          // S175: at a question Ctrl-C and Ctrl-D end it with an empty answer, and so does every later question
          this.interrupt();
          continue;
        }
        if (code === KEY_CTRL_C) this.#push({ type: 'interrupt' });
        continue;
      }
      if (code === 0x0d || code === 0x0a) {
        if (code === 0x0a && afterCr) continue; // CRLF is one Enter
        this.#lastWasCr = code === 0x0d;
        this.#write(this.#deps.stdout, '\n');
        const line = this.#buffer;
        this.#buffer = '';
        this.#endLine(line);
        continue;
      }
      if (code === KEY_BACKSPACE || code === KEY_DELETE) {
        if (this.#buffer === '') continue;
        this.#buffer = Array.from(this.#buffer).slice(0, -1).join('');
        this.#write(this.#deps.stdout, '\b \b');
        continue;
      }
      if (code < 0x20 || (code >= 0x80 && code <= 0x9f)) continue;
      if (this.#buffer === '' && this.#asks.length === 0 && (char === 'p' || char === 'P')) {
        this.#push({ type: 'key', key: 'p' });
        continue;
      }
      this.#buffer += char;
      this.#write(this.#deps.stdout, char);
    }
  }

  /**
   * A full line: it answers the oldest waiting ask; otherwise `p` alone is a key (cooked mode) and anything else a `line` event.
   * @param {string} line
   */
  #endLine(line) {
    const answer = this.#asks.shift();
    if (answer !== undefined) {
      answer(line);
      return;
    }
    if (!this.#raw && (line === 'p' || line === 'P')) this.#push({ type: 'key', key: 'p' });
    else this.#push({ type: 'line', text: line });
  }

  /** @param {TerminalEvent} event */
  #push(event) {
    const waiter = this.#waiters.shift();
    if (waiter !== undefined) waiter({ value: event, done: false });
    else this.#queue.push(event);
  }
}
