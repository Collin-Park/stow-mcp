// Group "helper": Terminal (api-link-v1 6.2; spec S32, S33, S92, S146). The ONLY reader of stdin and the ONLY writer to the terminal.
// Covered here: the C0/C1 strip of everything printed through print/printErr/ask, the raw QR path printRaw (the one unstripped path,
// and what it refuses), line splitting without raw mode, raw mode (echo, backspace, `p` only on an empty buffer, 0x03, Enter), the
// `ask` queue, and a seeded fuzz that no control character from a peer reaches the output.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Terminal } from '../../src/terminal.mjs';
import { StowError } from '../../src/errors.mjs';
import { StdinQueue, Capture } from './support/misc.mjs';
import { prng, flush } from './support/util.mjs';

function make({ raw = false } = {}) {
  const stdin = new StdinQueue();
  const modes = [];
  if (raw) stdin.setRawMode = (on) => { modes.push(on); return stdin; };
  const stdout = new Capture({ isTTY: true, columns: 120, rows: 50 });
  const stderr = new Capture({ isTTY: true });
  const term = new Terminal({ stdin, stdout, stderr, isTTY: true });
  return { term, stdin, stdout, stderr, modes };
}
/** All controls that must never reach the screen from print(): C0 (except LF and TAB) and C1. */
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u0080-\u009f]/;
const takeEvents = async (term, n) => {
  const it = term.events()[Symbol.asyncIterator]();
  const out = [];
  for (let i = 0; i < n; i++) out.push((await it.next()).value);
  return out;
};

// ---------------------------------------------------------------- print, printErr
test('S32 Terminal.print writes the text and one LF to stdout; printErr does the same to stderr and nothing to stdout', () => {
  const { term, stdout, stderr } = make();
  term.print('Paired with Pixel.');
  assert.equal(stdout.text(), 'Paired with Pixel.\n');
  term.printErr('Something went wrong.');
  assert.equal(stderr.text(), 'Something went wrong.\n');
  assert.equal(stdout.text(), 'Paired with Pixel.\n');
});

test('S32 Terminal.print and printErr strip every C0 and C1 control character except LF and TAB (ESC included, so an ANSI sequence loses its ESC); the other characters are untouched', () => {
  const { term, stdout, stderr } = make();
  const ALL = Array.from({ length: 0x20 }, (_, i) => String.fromCharCode(i)).join('') + Array.from({ length: 0x20 }, (_, i) => String.fromCharCode(0x80 + i)).join('');
  term.print(`a${ALL}b`);
  assert.equal(stdout.text(), 'a\t\nb\n', 'only TAB and LF survive between a and b');
  term.printErr(`x\u001b[2Jy\u009b31mz\u0007\u0000w`);
  assert.equal(stderr.text(), 'x[2Jy31mzw\n');
  stdout.clear();
  term.print('\u00e9\u{1F600} \u202e\u200b e\u0301 \u00a0 ');
  assert.equal(stdout.text(), '\u00e9\u{1F600} \u202e\u200b e\u0301 \u00a0 \n', 'letters, emoji, bidi and format characters, combining marks and NBSP are not C0/C1: print does not touch them (sanitizeLabel does that for peer names)');
});

test('S32 Terminal: a seeded fuzz of 2,000 strings made of controls, escapes, newlines and text never puts a C0/C1 control (other than LF and TAB) into stdout or stderr, whichever method prints them', (t) => {
  const seed = Number(process.env.STOW_TEST_SEED_NUM ?? 20261129);
  t.diagnostic(`seed=${seed}`);
  const r = prng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const atoms = ['\u001b[2J', '\u001b]0;title\u0007', '\u009b31m', '\r', '\n', '\t', '\u0000', '\u0008', '\u007f', '\u0085', 'abc', ' ', '\u202e', '\u{1F600}', '\u001b', '\u009d', '\u0090'];
  const { term, stdout, stderr } = make();
  for (let i = 0; i < 2000; i++) {
    const s = Array.from({ length: 1 + Math.floor(r() * 12) }, () => pick(atoms)).join('');
    term.print(s); term.printErr(s);
  }
  assert.doesNotMatch(stdout.text(), CONTROL);
  assert.doesNotMatch(stderr.text(), CONTROL);
  assert.ok(stdout.text().endsWith('\n') && stderr.text().endsWith('\n'));
});

// ---------------------------------------------------------------- printRaw (the QR path)
const SGR = (c) => `\u001b[${c}m`;
// v1.9.3 (S201): the lines of a QR are blanks and lower half blocks (U+2584) on the 256-colour codes 16 (black) and 231 (white)
const QR_LINE = `${SGR('48;5;231')}${SGR('38;5;16')}\u2584\u2584 \u2584${SGR('48;5;16')}${SGR('38;5;231')}\u2584 ${SGR('0')}`;
const QR_LINE2 = `${SGR('38;5;16;48;5;231')}  \u2584\u2584 ${SGR('0')}`;

test('S92 S146 Terminal.printRaw writes the QR lines to stdout byte for byte, each followed by one LF, ESC colour codes kept (the one path that is not stripped)', () => {
  const { term, stdout, stderr } = make();
  term.printRaw([QR_LINE, QR_LINE2, '']);
  assert.equal(stdout.text(), `${QR_LINE}\n${QR_LINE2}\n\n`);
  assert.equal(stderr.text(), '');
  // print() of the same line strips the ESC: it is NOT the way to draw a QR
  stdout.clear();
  term.print(QR_LINE);
  assert.doesNotMatch(stdout.text(), /\u001b/);
});

test('S201 Terminal.printRaw accepts exactly these colour codes: reset, 38;5;16, 38;5;231, 48;5;16, 48;5;231 (alone or joined with a semicolon), and only the blank and the lower half block as characters', () => {
  const good = [
    '', ' ', '\u2584', ' \u2584 \u2584',
    SGR('0'), SGR('38;5;16'), SGR('38;5;231'), SGR('48;5;16'), SGR('48;5;231'),
    `${SGR('38;5;16;48;5;231')}\u2584${SGR('0')}`, `${SGR('48;5;16;38;5;231')}\u2584${SGR('0')}`, `${SGR('48;5;231;48;5;16')} ${SGR('0')}`,
    `${SGR('48;5;231')}${' '.repeat(41)}${SGR('0')}`,
  ];
  for (const line of good) {
    const { term, stdout } = make();
    term.printRaw([line]);
    assert.equal(stdout.text(), `${line}\n`, JSON.stringify(line));
  }
});

test('S32 S92 Terminal.printRaw refuses any line that is not a QR line (other escape sequences, other text, a LF or CR inside, a control character): it throws StowError terminal_raw_refused and writes NOTHING, not even the good lines before the bad one', () => {
  const bad = {
    'clear screen': '\u001b[2J',
    'cursor move': `${QR_LINE}\u001b[10;10H`,
    'OSC title': '\u001b]0;pwned\u0007',
    'C1 CSI': '\u009b31m',
    'letters': `${QR_LINE}Phone: Pixel`,
    'digits (a code)': '123456',
    'LF inside': `${QR_LINE}\n${QR_LINE}`,
    'CR inside': `${QR_LINE}\r`,
    'NUL': `${QR_LINE}\u0000`,
    'BEL': '\u0007',
    'SGR bold': SGR('1'),
    'SGR other colour': SGR('38;2;255;0;0'),
    'SGR 24-bit black (v1.9.3: older macOS Terminal versions do not know it)': SGR('38;2;0;0;0'),
    'SGR 24-bit white background': SGR('48;2;255;255;255'),
    'SGR 24-bit colours joined': SGR('38;2;0;0;0;48;2;255;255;255'),
    'SGR 256-colour other index (17)': SGR('38;5;17'),
    'SGR 256-colour index 0': SGR('48;5;0'),
    'SGR 256-colour index 15': SGR('38;5;15'),
    'SGR 256-colour index 232': SGR('48;5;232'),
    'SGR theme colour (black, 30)': SGR('30'),
    'SGR theme colour (white background, 47)': SGR('47'),
    'SGR bright theme colour (97)': SGR('97'),
    'SGR default foreground (39)': SGR('39'),
    'SGR default background (49)': SGR('49'),
    'SGR reverse video (7)': SGR('7'),
    'SGR empty reset spelled ESC[m': '\u001b[m',
    'SGR 256-colour with a missing index': SGR('38;5'),
    'SGR 256-colour joined with bold': SGR('38;5;16;1'),
    'upper half block (U+2580): no longer drawn': `${QR_LINE}\u2580`,
    'full block (U+2588): no longer drawn': `${QR_LINE}\u2588`,
    'left half block (U+258C)': '\u258c',
    'a no-break space': '\u00a0',
    'a link (OSC 8)': '\u001b]8;;http://x\u001b\\\u2588\u001b]8;;\u001b\\',
    'an emoji': '\u{1F600}',
  };
  make().term.printRaw([QR_LINE, QR_LINE2]); // the good lines of this test are accepted, so a refusal below is the fault of the bad line
  for (const [name, line] of Object.entries(bad)) {
    const { term, stdout, stderr } = make();
    assert.throws(() => term.printRaw([QR_LINE, line, QR_LINE]), (e) => e instanceof StowError && e.code === 'terminal_raw_refused', name);
    assert.equal(stdout.bytes().length, 0, `${name}: nothing was written to stdout`);
    assert.equal(stderr.bytes().length, 0, `${name}: nothing was written to stderr`);
  }
  assert.throws(() => make().term.printRaw('not an array'), undefined, 'a string is not a list of lines');
});

// ---------------------------------------------------------------- stdin without raw mode
test('S32 Terminal without setRawMode: lines end at LF, ONE CR before the LF is stripped, chunks may split a line anywhere, and every line is a `line` event; `p` and `P` alone are `key` events; the end of stdin is `eof`', async () => {
  const { term, stdin, modes } = make();
  stdin.push('12'); stdin.push('3456\r'); stdin.push('\nabc\r\r\n');
  stdin.push('p\nP\n pp\nhello world\n');
  stdin.end();
  const ev = await takeEvents(term, 7);
  assert.deepEqual(ev, [
    { type: 'line', text: '123456' },
    { type: 'line', text: 'abc\r' },
    { type: 'key', key: 'p' },
    { type: 'key', key: 'p' },
    { type: 'line', text: ' pp' },
    { type: 'line', text: 'hello world' },
    { type: 'eof' },
  ]);
  assert.deepEqual(modes, [], 'no raw mode without setRawMode');
});

test('S32 Terminal ask: prints the question, resolves with the next full line (without line end); that line is NOT a `line` event; the next line without an ask is; a second ask waits for its own line', async () => {
  const { term, stdin, stdout } = make();
  const a1 = term.ask('Continue? [y/N] ');
  assert.match(stdout.text(), /Continue\? \[y\/N\]/);
  stdin.push('y\r\n');
  assert.equal(await a1, 'y');
  const a2 = term.ask('Again? ');
  stdin.push('no');
  await flush();
  let settled = false; a2.then(() => { settled = true; });
  await flush();
  assert.equal(settled, false, 'no full line yet');
  stdin.push('pe\nfree line\n');
  assert.equal(await a2, 'nope');
  const [first] = await takeEvents(term, 1);
  assert.deepEqual(first, { type: 'line', text: 'free line' }, 'the answered lines are gone; only the later one is an event');
});

test('S32 Terminal ask: control characters in the question are stripped like print; a line that equals p answers the ask (it is a key only when no ask is waiting)', async () => {
  const { term, stdin, stdout } = make();
  const a = term.ask('Name\u001b[2J? ');
  assert.doesNotMatch(stdout.text(), /\u001b/);
  stdin.push('p\n');
  assert.equal(await a, 'p');
});

// ---------------------------------------------------------------- raw mode
test('S32 S33 Terminal in raw mode: raw mode is switched on for reading and OFF again by close(); typed characters are echoed by the terminal itself; Enter (CR or LF) ends a line; backspace (0x7F and 0x08) removes the last character before it', async () => {
  const { term, stdin, stdout, modes } = make({ raw: true });
  const it = term.events()[Symbol.asyncIterator]();
  stdin.push('12');
  stdin.push(Buffer.from([0x33, 0x7f, 0x34, 0x08, 0x35, 0x0d]));
  const line = (await it.next()).value;
  assert.deepEqual(line, { type: 'line', text: '125' });
  assert.match(stdout.text(), /1/); assert.match(stdout.text(), /2/);
  assert.equal(modes[0], true, 'raw mode on');
  stdin.push('77\n');
  assert.deepEqual((await it.next()).value, { type: 'line', text: '77' });
  stdin.push(Buffer.from([0x7f, 0x7f, 0x7f, 0x0d]));
  assert.deepEqual((await it.next()).value, { type: 'line', text: '' }, 'backspace on an empty buffer does nothing and is not an error');
  term.close();
  assert.equal(modes.at(-1), false, 'close() leaves raw mode');
});

test('S32 Terminal in raw mode: `p` or `P` is a key event only when the line buffer is empty; after other characters it is just a letter', async () => {
  const { term, stdin } = make({ raw: true });
  const it = term.events()[Symbol.asyncIterator]();
  stdin.push('p');
  assert.deepEqual((await it.next()).value, { type: 'key', key: 'p' });
  stdin.push('P');
  assert.deepEqual((await it.next()).value, { type: 'key', key: 'p' });
  stdin.push('1p\r');
  assert.deepEqual((await it.next()).value, { type: 'line', text: '1p' });
  stdin.push(Buffer.from([0x31, 0x7f, 0x70]));   // 1, backspace, p: the buffer is empty again, so this p is a key
  assert.deepEqual((await it.next()).value, { type: 'key', key: 'p' });
  stdin.push('p\r');
  assert.deepEqual((await it.next()).value, { type: 'key', key: 'p' });
  assert.deepEqual((await it.next()).value, { type: 'line', text: '' }, 'the Enter after a key is an empty line');
  term.close();
});

test('S32 Terminal in raw mode: 0x03 (Ctrl-C) is an `interrupt` event, also in the middle of a line, and the half-typed line is dropped', async () => {
  const { term, stdin } = make({ raw: true });
  const it = term.events()[Symbol.asyncIterator]();
  stdin.push(Buffer.from([0x31, 0x32, 0x03]));
  assert.deepEqual((await it.next()).value, { type: 'interrupt' });
  stdin.push('99\r');
  assert.deepEqual((await it.next()).value, { type: 'line', text: '99' }, 'the 12 typed before Ctrl-C is gone');
  term.close();
});

test('S32 Terminal in raw mode: ask works the same way (the echo shows what is typed, backspace edits, Enter answers)', async () => {
  const { term, stdin, stdout } = make({ raw: true });
  const a = term.ask('Code: ');
  assert.match(stdout.text(), /Code:/);
  stdin.push('1234');
  stdin.push(Buffer.from([0x7f]));
  stdin.push('56\r');
  assert.equal(await a, '12356');
  term.close();
});
