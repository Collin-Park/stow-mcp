// The screen model of S197 and S198 checks itself first: a checker that cannot scroll, wrap or rewrite a line like a real terminal
// would let a broken block pass. Each test is one behaviour of a real terminal with a known answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Screen, ScreenStdout } from './support/screen.mjs';

test('screen model: a line feed on the last row scrolls once and the first row is gone; the cursor stays on the last row', () => {
  const s = new Screen(3, 10);
  s.write('a\nb\nc\nd');
  assert.deepEqual(s.lines(), ['b', 'c', 'd']);
  assert.equal(s.scrolls, 1);
  assert.deepEqual(s.cursor, { r: 2, c: 1 });
});

test('screen model: a last line without a line end does not scroll (exactly as many lines as rows)', () => {
  const s = new Screen(3, 10);
  s.write('a\nb\nc');
  assert.deepEqual(s.lines(), ['a', 'b', 'c']);
  assert.equal(s.scrolls, 0);
  s.write('\n');
  assert.equal(s.scrolls, 1, 'a line end after the last row scrolls');
});

test('screen model: a line that fills the last column waits (pending wrap): its line feed makes no blank row; one more character wraps', () => {
  const s = new Screen(4, 5);
  s.write('abcde\nfghij\nk');
  assert.deepEqual(s.lines(), ['abcde', 'fghij', 'k', '']);
  const t = new Screen(4, 5);
  t.write('abcdef');
  assert.deepEqual(t.lines(), ['abcde', 'f', '', '']);
});

test('screen model: cursor up, carriage return and erase rewrite a line in place without a scroll', () => {
  const s = new Screen(3, 20);
  s.write('one\ntwo\nthree');
  s.write('\x1b[1A\r\x1b[Kyellow\x1b[1B\x1b[5G');
  assert.deepEqual(s.lines(), ['one', 'yellow', 'three']);
  assert.equal(s.scrolls, 0);
  assert.deepEqual(s.cursor, { r: 2, c: 4 });
});

test('screen model: 24-bit colours are kept per cell and a reset clears them', () => {
  const s = new Screen(2, 6);
  s.write('\x1b[38;2;0;0;0;48;2;255;255;255m  ab\x1b[0mcd');
  assert.equal(s.cell(0, 0).bg, '255,255,255');
  assert.equal(s.cell(0, 2).fg, '0,0,0');
  assert.equal(s.cell(0, 4).bg, null);
  assert.equal(s.cell(0, 4).ch, 'c');
});

test('screen model: 256-colour codes are kept per cell as 256:<index>, apart from 24-bit colours; theme colours are not understood and are recorded', () => {
  const s = new Screen(2, 8);
  s.write('\x1b[48;5;231m \x1b[38;5;16;48;5;16m\u2584\x1b[0m\x1b[48;2;1;2;3m!\x1b[31m?');
  assert.equal(s.cell(0, 0).bg, '256:231');
  assert.equal(s.cell(0, 1).fg, '256:16');
  assert.equal(s.cell(0, 1).bg, '256:16');
  assert.equal(s.cell(0, 2).bg, '1,2,3');
  assert.deepEqual(s.unknown, ['SGR 31']);
  s.write('\x1b[0m');
  s.write('x');
  assert.equal(s.cell(0, 4).bg, null);
});

test('screen model: a sequence it does not know is recorded, never ignored silently', () => {
  const s = new Screen(2, 6);
  s.write('a\x1b[2Zb\x1b]0;title\x07');
  assert.equal(s.unknown.length, 2);
  assert.match(s.unknown[0], /CSI 2Z/);
});

test('screen model: save and restore of the cursor, erase of the whole display, insert and delete of characters', () => {
  const s = new Screen(3, 8);
  s.write('abcdef\x1b7\r\x1b[2Cxx\x1b8!');
  assert.equal(s.lines()[0], 'abxxef!');
  s.write('\x1b[2J');
  assert.deepEqual(s.lines(), ['', '', '']);
});

test('screen stdout: it keeps the capture of the test, reports its numbers and emits resize only when asked', () => {
  const sink = [];
  const so = new ScreenStdout(sink, { rows: 20, columns: 60 });
  let seen = 0;
  so.on('resize', () => { seen++; });
  so.write('hello');
  assert.deepEqual(sink, ['hello']);
  so.setSize(24, 80, { event: false });
  assert.equal(seen, 0);
  assert.deepEqual([so.rows, so.columns, so.screen.rows, so.screen.cols], [24, 80, 24, 80]);
  so.setSize(30, 100);
  assert.equal(seen, 1);
  assert.equal(so.listenerCount('resize'), 1);
});
