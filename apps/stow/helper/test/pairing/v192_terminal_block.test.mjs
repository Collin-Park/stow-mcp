// v1.9.2 terminal round (spec-link S197, S198; decisions Y1, Y2 of drafts/v192-terminal.md): `runConnect` on a screen model.
// Written from the spec and the decisions only; the code that draws the block was not read.
//
// Why it works: the claim of Y1 is about what a person SEES in a window of 24 rows, so every byte of stdout goes into a model of that
// terminal (support/screen.mjs, itself tested in screen_model.test.mjs) and the checks read the screen, not the bytes: the rows of the
// real renderer are where they were drawn, with the colours of S201 (v1.9.3), decodable by the independent decoder, the three lines are there once, and the
// window never scrolled after the block was complete. The loopback sockets, the TLS and the fake clock are the ones of connect_flow.
// Y2 is judged by the fake clock and the EventEmitter that stands for stdout: ten minutes of waiting, resize events, a terminal that
// sends none, Ctrl-C, and a pairing window that must start only when the code is drawn.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runConnect } from '../../src/connect.mjs';
import { renderQr, qrModules } from '../../src/qr.mjs';
import { makeEnv, RealPhone, parsePayload } from './support/connect_env.mjs';
import { ScreenStdout } from './support/screen.mjs';
import { decodeQr } from '../crypto/support/qrdecode.mjs';
import { oracleCells } from '../crypto/support/termpix.mjs';
import { flush } from '../helper/support/util.mjs';

const USING = (ip, port) => `Using Wi-Fi ${ip} port ${port}`;
const KEY = 'Phone cannot connect? Press P.';
const COUNTDOWN_START = 'Scan within 180 seconds.';
const COUNTDOWN_ANY = /^Scan within \d+ seconds\.$/;
const WAIT_TEXT = 'Make this window larger: at least 41 columns by 24 rows. The code then appears by itself.';
const HINT = 'If this computer has a firewall, allow node to receive connections on your home network.'; // S200 changed this: the test env says platform linux
const SGR = /\x1b\[[0-9;]*m/g;
const count = (text, part) => text.split(part).length - 1;
const QR_CHARS = /[▀▄█]/;

function begin(label, window) {
  const env = makeEnv(label);
  const so = new ScreenStdout(env.out, window);
  env.deps.stdout = so;
  const done = { settled: false, value: undefined };
  const p = runConnect(env.deps, { client: 'other' }).then(
    (v) => { done.settled = true; done.value = v; return v; },
    (e) => { done.settled = true; done.value = { threw: e }; return done.value; },
  );
  return { env, so, scr: so.screen, p, done };
}

async function finish(h, ...extras) {
  h.env.sigint();
  await Promise.race([h.p, new Promise((r) => setTimeout(r, 3000))]);
  for (const x of extras) x?.close?.();
  h.env.cleanup();
}

const dump = (scr) => scr.lines().map((t, i) => `${String(i).padStart(2)}|${t}`).join('\n');
// the modules that the SCREEN shows (S201): the colour of a cell's background is its upper module, a lower half block shows its foreground as the lower module
const modulesOfScreen = (scr, t0, count) => Array.from({ length: count }, (_, i) => i).flatMap((i) => {
  const row = Array.from({ length: 41 }, (_, c) => scr.cell(t0 + i, c));
  return [row.map((x) => x.bg === '256:16'), row.map((x) => (x.ch === '▄' ? x.fg === '256:16' : x.bg === '256:16'))];
});

/** the whole block on the screen, in place, black on white, the three lines once, nothing below */
function assertBlock(env, scr, label, { top, start = false } = {}) {
  const payload = env.qrPayload();
  assert.ok(payload, `${label}: the helper made a payload`);
  const { ip, port } = parsePayload(payload);
  const want = renderQr(payload, { rows: 100, columns: 200 }).lines.map((l) => l.replace(SGR, ''));
  assert.equal(want.length, 21, 'the real renderer draws 21 rows for 37 modules');
  const lines = scr.lines();
  const using = lines.flatMap((t, i) => (t.startsWith('Using Wi-Fi ') ? [i] : []));
  assert.equal(using.length, 1, `${label}: the Using Wi-Fi line is on the screen once\n${dump(scr)}`);
  const u = using[0];
  assert.equal(lines[u], USING(ip, port), `${label}: the Using Wi-Fi line\n${dump(scr)}`);
  assert.ok(u >= want.length, `${label}: the 21 rows of the code are above the Using Wi-Fi line\n${dump(scr)}`);
  const t0 = u - want.length;
  const oracle = oracleCells(qrModules(payload), 2);
  if (top !== undefined) assert.equal(t0, top, `${label}: the code is at row ${top} of the window\n${dump(scr)}`);
  for (let i = 0; i < want.length; i++) {
    assert.equal(scr.rowChars(t0 + i, 41), want[i], `${label}: row ${i} of the code\n${dump(scr)}`);
    assert.equal(scr.rowChars(t0 + i).slice(41).trim(), '', `${label}: nothing right of the code`);
    for (let c = 0; c < 41; c++) {
      // v1.9.3 (S201): every cell sets its background (256-colour 16 or 231); a lower half block also sets its foreground; no reverse video
      const cell = scr.cell(t0 + i, c);
      const [wantBg, wantFg] = [oracle[i][c].bg, oracle[i][c].fg];
      assert.deepEqual([cell.bg, cell.rev], [wantBg, false], `${label}: row ${i} column ${c} has the background of the upper module`);
      if (wantFg !== null) assert.equal(cell.fg, wantFg, `${label}: row ${i} column ${c} has the foreground of the lower module`);
    }
  }
  assert.ok(COUNTDOWN_ANY.test(lines[u + 1]), `${label}: the countdown line is directly under the Using Wi-Fi line, got ${JSON.stringify(lines[u + 1])}`);
  if (start) assert.equal(lines[u + 1], COUNTDOWN_START, `${label}: the countdown starts at 180 seconds`);
  assert.equal(lines[u + 2], KEY, `${label}: the key line is directly under the countdown`);
  for (let r = u + 3; r < lines.length; r++) assert.equal(lines[r], '', `${label}: row ${r} under the block is empty`);
  assert.equal(lines.filter((t) => COUNTDOWN_ANY.test(t)).length, 1, `${label}: one countdown line`);
  assert.equal(lines.filter((t) => t === KEY).length, 1, `${label}: one key line`);
  for (const r of [u, u + 1, u + 2]) for (let c = 0; c < scr.cols; c++) assert.equal(scr.cell(r, c).bg, null, `${label}: the text lines carry no white background (row ${r} column ${c})`);
  // the independent decoder reads the payload back from the SCREEN, and the margin of 2 modules is light
  const modules = modulesOfScreen(scr, t0, want.length);
  for (const y of [0, 1, 40, 41]) assert.ok(modules[y].every((x) => x === false), `${label}: margin row ${y}`);
  for (const row of modules) for (const x of [0, 1, 39, 40]) assert.equal(row[x], false, `${label}: margin column ${x}`);
  assert.equal(decodeQr(modules.slice(2, 39).map((r) => r.slice(2, 39))).text, payload, `${label}: the code on the screen decodes to the payload`);
  assert.deepEqual(scr.unknown, [], `${label}: the model understood every byte`);
  return { u, t0 };
}

const keyShown = (scr) => scr.lines().includes(KEY);

// ================================================================ Y1 (S197): the block in a window of 24 rows
for (const [rows, columns] of [[24, 80], [24, 41], [25, 100], [50, 120]]) {
  test(`S197 a window of ${rows} rows by ${columns} columns: the code and the three lines are on the screen, in place, once, and stay there after 10 countdown steps and the 20 s key line`, { timeout: 60000 }, async () => {
    const h = begin(`y1-${rows}x${columns}`, { rows, columns });
    const { env, scr } = h;
    try {
      await env.until(() => keyShown(scr), 'the key line on the screen');
      await flush();
      const first = assertBlock(env, scr, 'after the whole block', { top: rows === 24 ? 0 : undefined, start: true });
      if (rows === 24) assert.deepEqual(scr.cursor.r, 23, 'the cursor stays on the last row of a 24 row window');
      assert.notEqual(env.text().at(-1), '\n', 'the last line has no line end');
      assert.equal(count(env.text(), HINT), 1, 'the firewall hint is printed once');
      assert.ok(env.text().indexOf(HINT) < env.text().search(QR_CHARS), 'the firewall hint is printed before the first row of the code, not under it');
      const scrolls = scr.scrolls;
      for (let i = 1; i <= 10; i++) {
        env.clock.advance(1000);
        await flush();
        const now = assertBlock(env, scr, `after countdown step ${i}`, { top: rows === 24 ? 0 : first.t0 });
        assert.equal(now.u, first.u, `step ${i}: the block did not move`);
        assert.equal(scr.scrolls, scrolls, `step ${i}: the window did not scroll`);
        assert.notEqual(env.text().at(-1), '\n', `step ${i}: stdout does not end with a line end`);
      }
      env.clock.advance(10_000); // 20 s: the machine offers the key line again
      await flush();
      env.clock.advance(1000);
      await flush();
      assertBlock(env, scr, 'after the 20 s key line', { top: rows === 24 ? 0 : first.t0 });
      assert.equal(scr.scrolls, scrolls, 'the window did not scroll up to and after 21 s');
      assert.notEqual(env.text().at(-1), '\n');
    } finally { await finish(h); }
  });
}

test('S197 the first ordinary line after the block starts on a row of its own: the phone prompt is not appended to the key line', { timeout: 60000 }, async () => {
  const h = begin('y1-glue', { rows: 24, columns: 80 });
  const { env, scr } = h;
  let phone;
  try {
    await env.until(() => keyShown(scr), 'the key line');
    const parsed = parsePayload(env.qrPayload());
    phone = new RealPhone(env, 'y1glue');
    phone.scan(env.qrPayload());
    assert.equal(await phone.dial(parsed.ip, parsed.port), true);
    await phone.hello();
    await phone.reveal();
    await phone.proof();
    await env.until(() => env.text().includes('Type the 6 digits shown on THAT phone'), 'the phone prompt');
    await flush();
    const lines = scr.lines();
    assert.ok(lines.some((t) => t.startsWith('Phone: Test Phone, id ')), `the prompt starts a row of its own\n${dump(scr)}`);
    for (const t of lines.filter((x) => x.includes('Press P.'))) assert.equal(t, KEY, 'nothing is glued to the key line');
    assert.deepEqual(scr.unknown, []);
  } finally { await finish(h, phone); }
});

test('S197 pressing P: the question for the phone address starts on a row of its own, not on the key line', { timeout: 60000 }, async () => {
  const h = begin('y1-pkey', { rows: 24, columns: 80 });
  const { env, scr } = h;
  try {
    await env.until(() => keyShown(scr), 'the key line');
    env.stdin.push('p\n');
    await env.until(() => env.text().includes("Type the phone's address and port"), 'the address question');
    await flush();
    const lines = scr.lines();
    assert.ok(lines.some((t) => t.startsWith("Type the phone's address and port as shown on the phone")), `the question starts a row of its own\n${dump(scr)}`);
    assert.ok(!lines.some((t) => t.includes('Press P.') && t.includes('Type the phone')), 'not glued to the key line');
    assert.deepEqual(scr.unknown, []);
  } finally { await finish(h); }
});

// ================================================================ Y2 (S198): a window that is too small waits
test('S198 a small window: the text is printed once, no code and no pairing line appear, the run still waits after 10 minutes, resizes to sizes that are still too small print nothing, and a big enough window shows the code with a full 180 s window', { timeout: 120000 }, async () => {
  const h = begin('y2-wait', { rows: 20, columns: 60 });
  const { env, so, scr, done } = h;
  try {
    await env.until(() => env.text().includes('Make this window larger'), 'the wait text');
    await flush();
    assert.equal(count(env.text(), WAIT_TEXT), 1, 'the exact text, once');
    assert.equal(count(env.text(), 'Make this window larger'), 1);
    assert.doesNotMatch(env.text(), /[▀▄█]|Using Wi-Fi|Press P|Scan within/, 'no code and no pairing line while it waits');
    for (let i = 0; i < 10; i++) { env.clock.advance(60_000); await flush(2); }
    assert.equal(done.settled, false, 'ten minutes of fake time later the run still waits');
    assert.equal(count(env.text(), 'Make this window larger'), 1, 'the text is not repeated while it waits');
    assert.doesNotMatch(env.text(), /[▀▄█]|Using Wi-Fi|Press P|Scan within/);
    for (const [r, c] of [[21, 60], [22, 70], [24, 40], [23, 200]]) { so.setSize(r, c); await flush(); }
    assert.equal(count(env.text(), 'Make this window larger'), 1, 'resize events to sizes that are still too small print nothing');
    assert.doesNotMatch(env.text(), /[▀▄█]|Using Wi-Fi|Press P|Scan within/);
    assert.equal(done.settled, false);
    so.setSize(24, 80);
    await env.until(() => keyShown(scr), 'the code after the window grew');
    await flush();
    assertBlock(env, scr, 'after the window grew', { top: 0, start: true });
    assert.equal(count(env.text(), 'Make this window larger'), 1);
    env.clock.advance(179_000);
    await flush();
    assert.equal(done.settled, false, 'the pairing window of 3 minutes started when the code was drawn: 179 s later it is still open');
    assert.doesNotMatch(env.text(), /Pairing timed out/);
    env.clock.advance(1000);
    await env.until(() => done.settled, 'the end of the pairing window');
    assert.equal(done.value, 1);
    assert.match(env.text(), /Pairing timed out\. Run the command again\./);
    assert.equal(so.listenerCount('resize'), 0, 'the resize listener is removed when the run ends');
    assert.equal(env.clock.pending(), 0, 'no timer is left on the clock');
  } finally { await finish(h); }
});

test('S198 a terminal that never sends a resize event is looked at again every 2 s on the clock', { timeout: 60000 }, async () => {
  const h = begin('y2-poll', { rows: 20, columns: 60 });
  const { env, so, scr, done } = h;
  try {
    await env.until(() => env.text().includes('Make this window larger'), 'the wait text');
    for (let i = 0; i < 5; i++) { env.clock.advance(2000); await flush(2); }
    assert.equal(count(env.text(), 'Make this window larger'), 1, 'looking again does not print the text again');
    assert.doesNotMatch(env.text(), /[▀▄█]/);
    so.setSize(24, 80, { event: false });
    env.clock.advance(2000);
    await env.until(() => keyShown(scr), 'the code at the next look');
    await flush();
    assertBlock(env, scr, 'after the 2 s look', { top: 0, start: true });
    assert.equal(done.settled, false);
    assert.equal(count(env.text(), 'Make this window larger'), 1);
  } finally { await finish(h); }
});

test('S198 Ctrl-C ends the wait: exit 1, nothing stored, no code, no listener and no timer left; a later resize prints nothing', { timeout: 60000 }, async () => {
  const h = begin('y2-sigint', { rows: 20, columns: 60 });
  const { env, so, p } = h;
  try {
    await env.until(() => env.text().includes('Make this window larger'), 'the wait text');
    env.sigint();
    const result = await Promise.race([p, new Promise((r) => setTimeout(() => r('still waiting'), 3000))]);
    assert.equal(result, 1, 'the run ended with exit code 1');
    assert.doesNotMatch(env.text(), /[▀▄█]|Using Wi-Fi/);
    assert.deepEqual(env.pairingFiles(), []);
    assert.equal(so.listenerCount('resize'), 0);
    assert.equal(env.clock.pending(), 0);
    const before = env.text();
    so.setSize(24, 80);
    env.clock.advance(10_000);
    await flush();
    assert.equal(env.text(), before, 'after the end nothing is printed any more');
  } finally { await finish(h); }
});

test('S198 a stdout that gives no size is taken as 24 rows by 80 columns, each number on its own', { timeout: 60000 }, async () => {
  const a = begin('y2-undefined', { rows: undefined, columns: undefined });
  try {
    await a.env.until(() => keyShown(a.scr), 'the code with no size given');
    await flush();
    assertBlock(a.env, a.scr, 'no rows and no columns', { top: 0, start: true });
    assert.doesNotMatch(a.env.text(), /Make this window larger/);
  } finally { await finish(a); }
  const b = begin('y2-undefined-columns', { rows: 40, columns: undefined, screenCols: 80 });
  try {
    await b.env.until(() => keyShown(b.scr), 'the code with no columns given');
    assert.doesNotMatch(b.env.text(), /Make this window larger/);
  } finally { await finish(b); }
  const c = begin('y2-narrow', { rows: undefined, columns: 30, screenRows: 24, screenCols: 30 });
  try {
    await c.env.until(() => c.env.text().includes('Make this window larger'), 'the wait text for 30 columns');
    assert.equal(count(c.env.text(), WAIT_TEXT), 1, 'the need is 41 columns by 24 rows; rows were not given, 24 is enough');
    c.so.setSize(undefined, 80);
    await c.env.until(() => keyShown(c.scr), 'the code once the columns are enough');
    await flush();
    assertBlock(c.env, c.scr, 'rows taken as 24', { top: 0 });
  } finally { await finish(c); }
});

test('S198 a window that gets too small while the code is on the screen is not an error: no text, no end, the phone can still connect', { timeout: 60000 }, async () => {
  const h = begin('y2-shrink', { rows: 24, columns: 80 });
  const { env, so, scr, done } = h;
  let phone;
  try {
    await env.until(() => keyShown(scr), 'the code');
    const scrolls = scr.scrolls;
    so.setSize(10, 30, { model: false });
    await flush();
    env.clock.advance(1000);
    await flush();
    assert.doesNotMatch(env.text(), /Make this window larger/);
    assert.equal(done.settled, false);
    assertBlock(env, scr, 'after the window got too small', { top: 0 });
    assert.equal(scr.scrolls, scrolls);
    const parsed = parsePayload(env.qrPayload());
    phone = new RealPhone(env, 'y2shrink');
    phone.scan(env.qrPayload());
    assert.equal(await phone.dial(parsed.ip, parsed.port), true, 'the pairing listener still answers');
  } finally { await finish(h, phone); }
});
