// v1.9.2 terminal round (S197, S198) on a REAL pseudo terminal: the real `main` with the real `process.stdout` (its real `rows` and
// `columns`, its real 'resize' event after a real SIGWINCH) and the real clock; only loopback is allowed (fixtures/block_child.mjs),
// so no firewall prompt appears. The bytes of the terminal go into the screen model of support/screen.mjs.
//
// Why it works: the in-process tests inject a fake stdout; this file shows that the real Node terminal gives the numbers and the event
// the helper reads, that a default 80x24 window shows the whole code, and that a window that grows during the wait shows it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Screen } from './support/screen.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PTY = path.join(HERE, 'fixtures', 'pty_window.py');
const CHILD = path.join(HERE, 'fixtures', 'block_child.mjs');
const python = (() => { try { execFileSync('python3', ['--version']); return true; } catch { return false; } })();
const KEY = 'Phone cannot connect? Press P.';
const WAIT_TEXT = 'Make this window larger: at least 41 columns by 24 rows. The code then appears by itself.';

function run(spec) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'stow-pty-'));
  try {
    const env = { PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: path.join(home, 'state'), LANG: 'C.UTF-8', TERM: 'xterm-256color' };
    const r = spawnSync('python3', [PTY, JSON.stringify({ cmd: [process.execPath, CHILD, 'connect', '--client', 'other', '--ip', '127.0.0.1'], env, cwd: home, ...spec })], { encoding: 'utf8', timeout: 60000 });
    if (r.status !== 0) throw new Error(`pty_window failed: ${r.stderr}${r.stdout}`);
    return JSON.parse(r.stdout.trim().split('\n').pop());
  } finally { rmSync(home, { recursive: true, force: true }); }
}

function replay(output, marks, rows, cols) {
  const scr = new Screen(rows, cols);
  let at = 0;
  for (const m of marks) { scr.write(output.slice(at, m.offset)); scr.resize(m.rows, m.cols); at = m.offset; }
  scr.write(output.slice(at));
  return scr;
}

function assertWholeBlock(scr, label) {
  const lines = scr.lines();
  const u = lines.findIndex((t) => t.startsWith('Using Wi-Fi 127.0.0.1 port '));
  assert.ok(u >= 21, `${label}: the Using Wi-Fi line is under 21 rows of code\n${lines.join('\n')}`);
  assert.equal(lines.filter((t) => t.startsWith('Using Wi-Fi ')).length, 1);
  assert.equal(lines[u + 1], 'Scan within 180 seconds.', label);
  assert.equal(lines[u + 2], KEY, label);
  for (let i = 0; i < 21; i++) {
    const row = scr.rowChars(u - 21 + i, 41);
    assert.match(row, /^[ ▄]{41}$/, `${label}: code row ${i}`);
    // v1.9.3 (S201): every cell sets a black or white background by its 256-colour code; a lower half block also sets its foreground
    for (let c = 0; c < 41; c++) {
      const cell = scr.cell(u - 21 + i, c);
      assert.ok(cell.bg === '256:16' || cell.bg === '256:231', `${label}: row ${i} column ${c} has the background ${cell.bg}`);
      if (cell.ch === '\u2584') assert.ok(cell.fg === '256:16' || cell.fg === '256:231', `${label}: row ${i} column ${c} has the foreground ${cell.fg}`);
      assert.doesNotMatch(row[c], /[\u2580\u2588]/, `${label}: no upper half block and no full block`);
    }
  }
  assert.ok(lines.slice(u - 21, u).some((t) => /▄/.test(t)));
  assert.deepEqual(scr.unknown, [], label);
  return u;
}

test('S197 a real 24x80 terminal shows the whole code and the three lines: the first row of the code is at the top of the window and nothing scrolled after the block', { skip: !python, timeout: 90000 }, () => {
  const r = run({ rows: 24, cols: 80, steps: [{ expect: KEY, send: '\x03' }], exit_within: 5, timeout: 40 });
  assert.equal(r.exited, true, r.output);
  assert.equal(r.code, 1, 'Ctrl-C at the code ends the pairing with exit 1');
  const cut = r.output.indexOf(KEY) + KEY.length;
  const scr = replay(r.output.slice(0, cut), [], 24, 80);
  const u = assertWholeBlock(scr, 'real 24x80');
  assert.equal(u, 21, 'the code starts at row 0 of the 24 row window');
  assert.equal(scr.cursor.r, 23);
});

test('S198 a real 20x60 terminal: the text comes once, and when the window is made 24x80 (a real SIGWINCH) the code appears by itself', { skip: !python, timeout: 90000 }, () => {
  const r = run({
    rows: 20, cols: 60,
    steps: [{ expect: 'Make this window larger', wait: 1.5, resize: [24, 80] }, { expect: KEY, send: '\x03' }],
    exit_within: 5, timeout: 40,
  });
  assert.equal(r.exited, true, r.output);
  assert.equal(r.code, 1);
  assert.deepEqual(r.alive, [true, true], `the run waited 1.5 s in the small window and the code appeared after the resize\n${r.output}`);
  assert.equal(r.stepsDone, 2);
  assert.equal(r.output.split('Make this window larger').length - 1, 1, 'the text is printed once');
  assert.ok(r.output.includes(WAIT_TEXT), 'the decided text');
  const cut = r.output.indexOf(KEY) + KEY.length;
  const scr = replay(r.output.slice(0, cut), r.marks.filter((m) => m.offset <= cut), 20, 60);
  assertWholeBlock(scr, 'after the real resize');
});

test('S198 a real 20x60 terminal: Ctrl-C ends the wait with exit 1 and no code was drawn', { skip: !python, timeout: 90000 }, () => {
  const r = run({ rows: 20, cols: 60, steps: [{ expect: 'Make this window larger', wait: 1.5, send: '\x03' }], exit_within: 5, timeout: 40 });
  assert.deepEqual(r.alive, [true], `the run was still waiting 1.5 s after the text\n${r.output}`);
  assert.equal(r.exited, true, `the run ended after Ctrl-C\n${r.output}`);
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.output, /[▀▄█]|Using Wi-Fi/);
});
