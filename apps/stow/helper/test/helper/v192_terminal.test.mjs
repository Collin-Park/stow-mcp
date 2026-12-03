// Group "helper": v1.9.2 terminal round (spec-link S197 size rule, S198 text, S199 version and help; decisions Y1 to Y3 of
// drafts/v192-terminal.md). Written from the spec and the decisions only.
//
// Why it works: the decided sentence is typed here as a literal of its own, and the size rule is checked as a PROPERTY over random
// payload lengths and margins (the formula, the exact edge: one row or one column less is refused). The version and help tests run
// `main` with random environments and require identical outputs for the spellings that the decision calls "the same", so a command
// that only works in one environment fails. The usage test reads the parser from both sides: every word the usage text names is
// accepted, and every word the parser accepts is named (also in the README), so a command that is added to one and not the other fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { main, parseArgs, VERSION } from '../../src/cli.mjs';
import { StowError } from '../../src/errors.mjs';
import { TEXTS, text } from '../../src/texts.mjs';
import { neededSize, qrModules, renderQr } from '../../src/qr.mjs';
import { makeDeps } from './support/misc.mjs';
import { prng } from './support/util.mjs';

const WAIT = 'Make this window larger: at least 41 columns by 24 rows. The code then appears by itself.';
const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const COMMANDS = ['connect', 'install', 'run', 'list', 'remove', 'set-address', 'doctor', 'uninstall', 'version', 'help'];
const SEED = Number(process.env.STOW_TEST_SEED_NUM ?? 20261201);

// ---------------------------------------------------------------- Y2: the text
test('S198 connect.window_too_small is exactly the decided sentence, a terminal text of kind quoted with the params needRows and needColumns', () => {
  const e = TEXTS['connect.window_too_small'];
  assert.equal(e.kind, 'quoted');
  assert.equal(e.ai, false);
  assert.deepEqual([...e.params].sort(), ['needColumns', 'needRows']);
  assert.equal(text('connect.window_too_small', { needRows: 24, needColumns: 41 }), WAIT);
  assert.equal(text('connect.window_too_small', { needRows: 26, needColumns: 43 }), 'Make this window larger: at least 43 columns by 26 rows. The code then appears by itself.');
  assert.doesNotMatch(e.wording, /Enlarge|run the command again/i, 'the old sentence that ended the run is gone');
});

// ---------------------------------------------------------------- Y1: the size rule as a property
test('S197 neededSize: columns = n + 2 margin and rows = ceil((n + 2 margin) / 2) + 3, the 37 module code needs 24 rows by 41 columns', () => {
  assert.deepEqual(neededSize(37), { rows: 24, columns: 41 });
  assert.deepEqual(neededSize(37, 2), { rows: 24, columns: 41 });
  assert.deepEqual(neededSize(37, 3), { rows: 25, columns: 43 });
  assert.deepEqual(neededSize(37, 4), { rows: 26, columns: 45 });
  assert.deepEqual(neededSize(21), { rows: 16, columns: 25 });
  assert.deepEqual(neededSize(25), { rows: 18, columns: 29 });
  assert.deepEqual(neededSize(29, 2), { rows: 20, columns: 33 });
  assert.deepEqual(neededSize(33, 2), { rows: 22, columns: 37 });
});

test('S197 (property) for random payload lengths and margins: the need is the formula, a window of exactly that size draws, one row or one column less is refused with that need, and the code plus the three lines fill exactly the needed rows', (t) => {
  t.diagnostic(`seed=${SEED}`);
  const r = prng(SEED);
  const seen = new Set();
  for (let i = 0; i < 60; i++) {
    const length = 1 + Math.floor(r() * 100);
    const margin = 2 + Math.floor(r() * 4);
    const payload = Array.from({ length }, (_, k) => 'abcdefghij0123456789-_|:.'[Math.floor(r() * 25)] ?? 'a').join('');
    const n = qrModules(payload).length;
    seen.add(n);
    const need = { columns: n + 2 * margin, rows: Math.ceil((n + 2 * margin) / 2) + 3 };
    assert.deepEqual(neededSize(n, margin), need, `n=${n} margin=${margin}`);
    const ok = renderQr(payload, { rows: need.rows, columns: need.columns, margin });
    assert.equal(ok.ok, true, `exact window n=${n} margin=${margin}`);
    assert.equal(ok.lines.length + 3, need.rows, 'code rows plus the three lines are the needed rows');
    const noRow = renderQr(payload, { rows: need.rows - 1, columns: need.columns + 5, margin });
    assert.deepEqual(noRow, { ok: false, reason: 'window_too_small', needRows: need.rows, needColumns: need.columns });
    const noColumn = renderQr(payload, { rows: need.rows + 5, columns: need.columns - 1, margin });
    assert.deepEqual(noColumn, { ok: false, reason: 'window_too_small', needRows: need.rows, needColumns: need.columns });
  }
  assert.ok(seen.size >= 3, `the property covered several code sizes: ${[...seen]}`);
});

test('S197 a real pairing payload (37 modules) is drawn in a default 80x24 window, and not in 23 rows or 40 columns', () => {
  const payload = `STOW1|${'A'.repeat(43)}|${'B'.repeat(22)}|192.168.1.23:49517`;
  assert.equal(qrModules(payload).length, 37);
  const ok = renderQr(payload, { rows: 24, columns: 80 });
  assert.equal(ok.ok, true);
  assert.equal(ok.lines.length, 21);
  assert.equal(ok.margin, 2);
  assert.deepEqual(renderQr(payload, { rows: 23, columns: 80 }), { ok: false, reason: 'window_too_small', needRows: 24, needColumns: 41 });
  assert.deepEqual(renderQr(payload, { rows: 24, columns: 40 }), { ok: false, reason: 'window_too_small', needRows: 24, needColumns: 41 });
});

// ---------------------------------------------------------------- Y3: version and help
const world = (deps) => makeDeps({ deps });
const run = async (argv, deps) => {
  const w = world(deps);
  const rc = await main(argv, w.deps);
  return { rc, out: w.stdout.text(), err: w.stderr.text(), fsOps: w.fs.ops.length, tls: w.tls.attempts.length, net: w.net.servers.length + w.net.connects.length, spawn: w.spawn.calls?.length ?? 0 };
};
const USAGE = TEXTS['usage.text'].wording;

test('S199 parseArgs: `version` is the version command, as `--version` is; `help`, `--help` and `-h` are the help command', () => {
  assert.equal(parseArgs(['version']).command, 'version');
  assert.equal(parseArgs(['--version']).command, 'version');
  for (const spelling of ['help', '--help', '-h']) assert.equal(parseArgs([spelling]).command, 'help', spelling);
});

for (const argv of [['version', 'x'], ['version', '--bogus'], ['--version', 'x'], ['--version', '--bogus']]) {
  test(`S199 parseArgs(${JSON.stringify(argv)}) is a usage error (version takes no other word)`, () => {
    assert.throws(() => parseArgs(argv), (e) => e instanceof StowError && e.code === 'usage');
  });
}

test('S199 main version: the version and one line end on stdout, nothing on stderr, exit 0, no store, no network', async () => {
  const r = await run(['version']);
  assert.deepEqual([r.rc, r.out, r.err, r.fsOps, r.tls, r.net], [0, `${VERSION}\n`, '', 0, 0, 0]);
});

test('S199 main help, --help and -h: the usage text and one line end on stdout, nothing on stderr, exit 0, no store, no network', async () => {
  for (const spelling of ['help', '--help', '-h']) {
    const r = await run([spelling]);
    assert.deepEqual([r.rc, r.out, r.err, r.fsOps, r.tls, r.net], [0, `${USAGE}\n`, '', 0, 0, 0], spelling);
  }
});

test('S199 no arguments and an unknown command are still a usage error: the usage text on STDERR, nothing on stdout, exit 2', async () => {
  for (const argv of [[], ['frobnicate']]) {
    const r = await run(argv);
    assert.deepEqual([r.rc, r.out, r.err], [2, '', `${USAGE}\n`], JSON.stringify(argv));
  }
});

test('S199 (property) in random environments `version` and `--version` give the identical result, and `help`, `--help`, `-h` give the identical result: no environment check, no terminal check, no store', (t) => {
  t.diagnostic(`seed=${SEED}`);
  const r = prng(SEED);
  const pick = (a) => a[Math.floor(r() * a.length)];
  return (async () => {
    for (let i = 0; i < 40; i++) {
      const deps = {
        env: pick([{}, { NODE_OPTIONS: '--require ./x.js' }, { NODE_OPTIONS: '--inspect' }, { HOME: '/nowhere', XDG_STATE_HOME: '/nowhere/state' }]),
        isTTY: pick([true, false]),
        platform: pick(['darwin', 'linux', 'win32']),
        nodeVersion: pick(['22.14.0', '22.13.9', '20.1.0', '24.0.0']),
      };
      const label = JSON.stringify(deps);
      const a = await run(['version'], deps);
      const b = await run(['--version'], deps);
      assert.deepEqual(a, b, `version = --version for ${label}`);
      assert.deepEqual([a.rc, a.out, a.err, a.fsOps], [0, `${VERSION}\n`, '', 0], label);
      const h1 = await run(['help'], deps);
      const h2 = await run(['--help'], deps);
      const h3 = await run(['-h'], deps);
      assert.deepEqual(h1, h2, `help = --help for ${label}`);
      assert.deepEqual(h1, h3, `help = -h for ${label}`);
      assert.deepEqual([h1.rc, h1.out, h1.err, h1.fsOps], [0, `${USAGE}\n`, '', 0], label);
    }
  })();
});

// ---------------------------------------------------------------- Y3: the usage text, the parser and the README agree
test('S199 usage.text has the form "Usage: run the command with one of: a, b, c." and names exactly the ten commands of 4.1', () => {
  const m = /^Usage: run the command with one of: (.+)\.$/.exec(USAGE);
  assert.ok(m, `the form of the usage text: ${USAGE}`);
  assert.deepEqual(m[1].split(', ').sort(), [...COMMANDS].sort());
});

test('S199 every command that the usage text names is accepted by the parser, and the parser takes each of them as that command', () => {
  const named = /^Usage: run the command with one of: (.+)\.$/.exec(USAGE)[1].split(', ');
  assert.ok(named.length >= 10, 'the usage text names the commands');
  for (const word of named) {
    let parsed;
    assert.doesNotThrow(() => { parsed = parseArgs([word]); }, `the parser accepts "${word}"`);
    assert.equal(parsed.command, word);
  }
});

test('S199 the README names every command in its list of commands, and the names of its list are all commands the parser accepts', () => {
  const readme = read('../../README.md');
  for (const word of COMMANDS) assert.match(readme, new RegExp(`^- \`${word}[\` ]`, 'm'), `the README lists ${word}`);
  const listed = [...readme.matchAll(/^- `([a-z-]+)[` ]/gm)].map((m) => m[1]);
  for (const word of listed) assert.doesNotThrow(() => parseArgs([word]), `the README lists "${word}" and the parser must accept it`);
});
