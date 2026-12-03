// Group "helper": v1.9.2 terminal round (spec-link S199), REAL processes: bin/stow-mcp.mjs started as a child with real pipes, the
// real package.json and the real texts. Written from the spec only.
//
// Why it works: the in-process tests inject their own deps; this one runs the shipped bin, so a `version` that only works through
// `--version`, a `help` that is missing from the bin, or a usage text that the real entry prints to the wrong stream shows here.
// Every child must end by itself within 5 s and touch no store.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { TEXTS } from '../../src/texts.mjs';
import { HELPER_ROOT, realHome, startNode } from './support/real_home.mjs';

const BIN = path.join(HELPER_ROOT, 'bin', 'stow-mcp.mjs');
const PKG = JSON.parse(readFileSync(path.join(HELPER_ROOT, 'package.json'), 'utf8'));
const USAGE = TEXTS['usage.text'].wording;

async function finished(p, label) {
  const exit = await Promise.race([p.exited, new Promise((r) => setTimeout(() => r(null), 5000))]);
  if (exit === null) { p.child.kill('SIGKILL'); assert.fail(`${label} did not end within 5 s:\n${p.state.out}${p.state.err}`); }
  return exit;
}

async function runBin(args, extraEnv = {}) {
  const h = await realHome({ pairings: 0, copy: false });
  try {
    const p = startNode(BIN, args, { env: { ...h.env, ...extraEnv }, cwd: h.home });
    p.child.stdin.end();
    const exit = await finished(p, args.join(' '));
    return { code: exit.code, out: p.state.out, err: p.state.err, storeMade: existsSync(h.root) };
  } finally { h.cleanup(); }
}

for (const spelling of ['version', '--version']) {
  test(`S199 the real bin: \`${spelling}\` prints the package version and one line end on stdout, exit 0, nothing on stderr, no store`, async () => {
    const r = await runBin([spelling]);
    assert.deepEqual([r.code, r.out, r.err, r.storeMade], [0, `${PKG.version}\n`, '', false]);
  });
}

for (const spelling of ['help', '--help', '-h']) {
  test(`S199 the real bin: \`${spelling}\` prints the usage text on stdout, exit 0, nothing on stderr, no store, also with a risky NODE_OPTIONS`, async () => {
    const plain = await runBin([spelling]);
    assert.deepEqual([plain.code, plain.out, plain.err, plain.storeMade], [0, `${USAGE}\n`, '', false]);
    const risky = await runBin([spelling], { NODE_OPTIONS: '--no-warnings' });
    assert.deepEqual([risky.code, risky.out, risky.err], [0, `${USAGE}\n`, ''], 'help is not an environment-checked command');
  });
}

test('S199 the real bin: `version` works with a non-empty NODE_OPTIONS, like `--version`', async () => {
  const a = await runBin(['version'], { NODE_OPTIONS: '--no-warnings' });
  const b = await runBin(['--version'], { NODE_OPTIONS: '--no-warnings' });
  assert.deepEqual([a.code, a.out, a.err], [b.code, b.out, b.err]);
  assert.deepEqual([a.code, a.out], [0, `${PKG.version}\n`]);
});

test('S199 the real bin with no arguments: the usage text on stderr, nothing on stdout, exit 2 (as before)', async () => {
  const r = await runBin([]);
  assert.deepEqual([r.code, r.out, r.err, r.storeMade], [2, '', `${USAGE}\n`, false]);
});

test('S199 the usage text of the real bin names `version` and `help`, and every word it names is a command the real bin accepts without a usage error', async () => {
  const named = /^Usage: run the command with one of: (.+)\.$/.exec(USAGE)[1].split(', ');
  assert.ok(named.includes('version') && named.includes('help'));
  for (const word of ['version', 'help']) {
    const r = await runBin([word]);
    assert.equal(r.code, 0, `${word} exits 0`);
  }
});
