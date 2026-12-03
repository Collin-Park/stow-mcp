// v1.9.3 Node floor (spec-link S203; decisions Q3 of drafts/v193-qr.md). Written from the spec and the decisions only.
//
// Why it works. The floor for people is the lowest 22.x on which the WHOLE helper suite passes, measured on 2026-12-01 on a Linux test machine
// (nvm): all folders pass on 22.0.0 (with one change of the test tool: the test runner of 22.0.0 does not wait for an async top-level `before`
// hook, see dial_real.test.mjs), and the crypto, helper and package folders also pass on 22.4.1 and 22.12.0. So the floor is 22.0.0 and the owner's Node 22.12.0 is accepted. 22.14 stays where it is a
// fact about npm: the release workflow template (S99). The tests below judge what a person or a program sees: which versions the check
// accepts or refuses (a seeded property test over versions), what the command line does on 22.12.0 (the owner's own Mac), and that no text of
// the package still says 22.14.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkEnvironment, MIN_NODE_VERSION } from '../../src/env.mjs';
import { main } from '../../src/cli.mjs';
import { TEXTS } from '../../src/texts.mjs';
import { makeDeps } from './support/misc.mjs';
import { Prng, seedFor } from '../crypto/support/prng.mjs';

const HELPER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('S203 the floor is 22.0.0 and the check says so in its refusal', () => {
  assert.equal(MIN_NODE_VERSION, '22.0.0');
  assert.deepEqual(checkEnvironment({ env: {}, nodeVersion: '21.7.3' }), { ok: false, code: 'node_too_old', textId: 'env.node_too_old', params: { have: '21.7.3', need: '22.0.0' } });
});

test('S203 property (seeded, 600 versions): every 22.x.y and every later major is accepted; every earlier major is refused with the version it was given', () => {
  const seed = seedFor('v193-node-versions');
  const prng = new Prng(seed);
  for (let i = 0; i < 600; i++) {
    const kind = i % 3;
    const v = kind === 0 ? `22.${prng.int(200)}.${prng.int(60)}` : kind === 1 ? `${23 + prng.int(60)}.${prng.int(30)}.${prng.int(30)}` : `${prng.int(22)}.${prng.int(100)}.${prng.int(100)}`;
    const r = checkEnvironment({ env: {}, nodeVersion: v });
    if (kind === 2) {
      assert.equal(r.ok, false, `seed ${seed}: ${v} is too old`);
      assert.deepEqual(r.params, { have: v, need: '22.0.0' }, v);
    } else assert.deepEqual(r, { ok: true }, `seed ${seed}: ${v} is accepted`);
  }
});

test('S203 the three versions that the floor was measured on are accepted: 22.0.0, 22.4.1 and 22.12.0 (the owner\'s Mac)', () => {
  for (const v of ['22.0.0', '22.4.1', '22.12.0']) assert.deepEqual(checkEnvironment({ env: {}, nodeVersion: v }), { ok: true }, v);
});

const world = (nodeVersion, extra = {}) => { const w = makeDeps({ deps: { isTTY: false, nodeVersion, ...extra } }); w.deps.stdin.end(); return w; };
const text = (w) => w.stdout.text() + w.stderr.text();

test('S203 on Node 22.12.0 (the owner\'s own Mac) `connect` is not refused for its Node: on a non-terminal it ends with the terminal sentence and exit 2, as on every accepted version', async () => {
  for (const v of ['22.0.0', '22.12.0', '22.13.9']) {
    const w = world(v);
    assert.equal(await main(['connect'], w.deps), 2, v);
    assert.ok(text(w).includes(TEXTS['connect.not_terminal'].wording.replaceAll('{package}', 'stow-mcp@0.1.0')), `${v}: the terminal sentence`);
    assert.ok(!text(w).includes('needs Node'), `${v}: no Node refusal`);
  }
});

test('S203 `run` and `doctor` on Node 22.12.0 are not refused for their Node either (S94: the Node check is the first step of connect, run and doctor)', async () => {
  for (const cmd of ['run', 'doctor']) {
    const w = world('22.12.0');
    const rc = await main([cmd], w.deps);
    assert.ok(!text(w).includes('needs Node'), `${cmd}: no Node refusal (exit ${rc})\n${text(w)}`);
  }
});

test('S203 a Node below the floor still prints the one clear message and nothing else happens: no store access, no network, exit 4 (21.9.1 for connect, run and doctor)', async () => {
  for (const cmd of ['connect', 'run', 'doctor']) {
    const w = world('21.9.1', { isTTY: true });
    assert.equal(await main([cmd], w.deps), 4, cmd);
    assert.ok(text(w).includes('This program needs Node 22.0.0 or newer. You have Node 21.9.1. Update Node and try again.'), `${cmd}: ${text(w)}`);
    assert.equal(w.fs.ops.length, 0, `${cmd}: no store access`);
    assert.equal(w.net.servers.length + w.net.connects.length + w.tls.attempts.length, 0, `${cmd}: no network`);
  }
});

test('S203 the texts of the package no longer say 22.14: README, the source, the binary, package.json and install-lines.json say "Node 22 or newer" or nothing', () => {
  const files = [];
  const walk = (dir) => { for (const n of readdirSync(dir)) { const p = path.join(dir, n); if (statSync(p).isDirectory()) walk(p); else files.push(p); } };
  walk(path.join(HELPER, 'src')); walk(path.join(HELPER, 'bin'));
  for (const f of ['README.md', 'package.json', 'install-lines.json']) files.push(path.join(HELPER, f));
  for (const f of files) assert.ok(!/22\.14/.test(readFileSync(f, 'utf8')), `${path.relative(HELPER, f)} still says 22.14`);
  assert.match(readFileSync(path.join(HELPER, 'README.md'), 'utf8'), /^Needs Node 22 or newer\./m, 'the README line');
});

test('S203 S99 stays: the release workflow template still sets Node 22.14.0 for publishing (that is what npm trusted publishing needs), in every job', () => {
  const t = readFileSync(path.join(HELPER, 'release/stow-mcp-release.yml'), 'utf8');
  const versions = [...t.matchAll(/node-version:\s*["']?([0-9.x]+)["']?/g)].map((m) => m[1]);
  assert.ok(versions.length >= 2, 'the test job and the stage job each set a Node');
  for (const v of versions) assert.equal(v, '22.14.0');
});
