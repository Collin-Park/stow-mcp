// Group "package": npm publish fix N4 (spec-link S238, with S181 and S241): the release workflow template runs the PUBLIC SUBSET and stages
// one package per job. Part of the PUBLIC SUBSET itself (S238): it reads only files of the helper folder.
//
// Why it works: the selection is judged by what the shell really hands to `node` (a fake `node` in PATH records every `--test` call, so the
// file lists and the skip patterns are the real ones that the step computes from release/public-subset.txt), and the integrity step is RUN twice with a
// fake `npm` (a wrong tarball must stop it before any install; the tarball whose hash is the constant must pass and be the file that is installed).
// A text rule alone ("the YAML says sha512") would pass with a step that never compares.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const read = (rel) => readFileSync(path.join(HELPER, rel), 'utf8');
const WORKFLOW = () => read('release/stow-mcp-release.yml');
const NPM_INTEGRITY = 'sha512-+k0tk7lRnpMUPnC7kTuU/yrV/mnFoPhJQ75VfLtZ6fwbzOVXaPsTE/Il9Pn1DHi482byMyqkHv/XsQ76mNjXLw==';

// ---------------------------------------------------------------- readers

/** The jobs of a workflow text: keys at two spaces under `jobs:`. */
function jobsOf(yml) {
  const at = yml.search(/^jobs:\s*$/m);
  assert.ok(at >= 0, 'the workflow has a jobs section');
  const jobs = {};
  let name = null;
  for (const line of yml.slice(at).split('\n').slice(1)) {
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (m) { name = m[1]; jobs[name] = []; continue; }
    if (name !== null) jobs[name].push(line);
  }
  return Object.fromEntries(Object.entries(jobs).map(([k, v]) => [k, v.join('\n')]));
}

/** The steps of a job body: the text of each `      - ...` item. */
const stepsOf = (jobBody) => jobBody.split(/^ {6}- /m).slice(1).map((s) => `      - ${s}`);

/** The shell text of the `run:` of a step (`run: |` block or one line). */
function runOf(step) {
  const lines = step.split('\n');
  const i = lines.findIndex((l) => /^\s*(- )?run:/.test(l));
  if (i < 0) return '';
  const first = lines[i].replace(/^\s*(- )?run:\s*/, '');
  if (!/^[|>][+-]?\s*$/.test(first)) return first;
  const indent = (lines[i + 1].match(/^ */) ?? [''])[0].length;
  const out = [];
  for (const l of lines.slice(i + 1)) {
    if (l.trim() !== '' && (l.match(/^ */) ?? [''])[0].length < indent) break;
    out.push(l.slice(indent));
  }
  return out.join('\n').trimEnd() + '\n';
}

/** `node --test` commands that have no file operand: the whole `test/` folder, a bare `.`, or nothing at all. An operand is `$VAR`, `"$VAR"` or a path ending in `.mjs`. */
function bareNodeTests(text) {
  const bare = [];
  for (const m of text.replace(/\\\n\s*/g, ' ').matchAll(/node --test\b([^\n]*)/g)) {
    const tokens = m[1].trim().split(/\s+/).filter(Boolean);
    const cmd = [];
    for (const t of tokens) { if (['&&', ';', '|', '||'].includes(t)) break; cmd.push(t); }
    const operands = cmd.filter((t) => !t.startsWith('-')).filter((t) => /^"?\$\{?\w+\}?"?$/.test(t) || /\.mjs$/.test(t));
    if (operands.length === 0) bare.push(m[0].trim());
  }
  return bare;
}

/** `release/public-subset.txt`: `{ exclude: [{ file, reason }], skip: [{ pattern, reason }] }`. */
function parseSubset(text) {
  const out = { exclude: [], skips: [] };
  for (const [i, raw] of text.split('\n').entries()) {
    if (raw.trim() === '' || raw.startsWith('#')) continue;
    const m = /^(exclude|skip) (.+?) \| (.+)$/.exec(raw);
    assert.ok(m, `line ${i + 1} is not "exclude|skip <x> | <reason>": ${raw}`);
    out[m[1] === 'skip' ? 'skips' : 'exclude'].push(m[1] === 'exclude' ? { file: m[2], reason: m[3] } : { pattern: m[2], reason: m[3] });
  }
  return out;
}

// ---------------------------------------------------------------- controls of the readers

test('S238 control: bareNodeTests finds a bare run, a folder, a dot and flags-only, and accepts a variable or a file', () => {
  assert.equal(bareNodeTests('run: node --test').length, 1);
  assert.equal(bareNodeTests('run: node --test test/').length, 1);
  assert.equal(bareNodeTests('run: node --test .').length, 1);
  assert.equal(bareNodeTests('run: node --test --test-concurrency=1 && echo done').length, 1);
  assert.equal(bareNodeTests('run: node --test --test-skip-pattern="$SKIPP" $FILES1').length, 0);
  assert.equal(bareNodeTests('run: node --test --test-concurrency=1 "${FILES2}"').length, 0);
  assert.equal(bareNodeTests('run: node --test test/crypto/a.test.mjs').length, 0);
  assert.equal(bareNodeTests('run: node --test \\\n  --test-concurrency=1 \\\n  $FILES').length, 0);
});

test('S238 control: parseSubset reads both kinds, and refuses a line without a reason', () => {
  const r = parseSubset('# c\n\nexclude helper/a.test.mjs | reads x\nskip S1 \\(P1\\) the thing | because\n');
  assert.deepEqual(r, { exclude: [{ file: 'helper/a.test.mjs', reason: 'reads x' }], skips: [{ pattern: 'S1 \\(P1\\) the thing', reason: 'because' }] });
  assert.throws(() => parseSubset('exclude helper/a.test.mjs |'));
  assert.throws(() => parseSubset('exclude helper/a.test.mjs'));
});

// ---------------------------------------------------------------- the jobs

test('S238 S241 S243 the workflow has the jobs test, publish and publish-stow-mpc, in this order (npm blocks stowmcp: no job for it)', () => {
  assert.deepEqual(Object.keys(jobsOf(WORKFLOW())), ['test', 'publish', 'publish-stow-mpc']);
});

test('S243 the workflow text never stages, names or describes a stowmcp job or folder (comments included)', () => {
  const text = WORKFLOW();
  assert.ok(!/publish-stowmcp/.test(text), 'no job publish-stowmcp');
  assert.ok(!/stubs\/stowmcp/.test(text), 'no working-directory or path of stubs/stowmcp');
  assert.equal(text.split('\n').filter((l) => /npm stage publish/.test(l) && !l.trim().startsWith('#')).length, 2, 'two staging commands: stow-mcp and stow-mpc');
});

test('S238 the test job has timeout-minutes 60, no token, no environment and no secret', () => {
  const body = jobsOf(WORKFLOW()).test;
  assert.match(body, /^ {4}timeout-minutes: 60\s*$/m);
  assert.ok(!/id-token:|environment:|secrets\./.test(body));
});

test('S238 the test job runs the explicit public subset: no `node --test` without a file operand', () => {
  const body = jobsOf(WORKFLOW()).test;
  assert.ok(/node --test/.test(body), 'the job runs node --test');
  assert.deepEqual(bareNodeTests(body), []);
});

test('S238 the test job has a step for crypto, helper and package and a step for pairing with --test-concurrency=1; both read release/public-subset.txt and pass --test-skip-pattern', () => {
  const steps = stepsOf(jobsOf(WORKFLOW()).test).map(runOf);
  const one = steps.filter((r) => r.includes('test/crypto') && r.includes('test/helper') && r.includes('test/package'));
  const two = steps.filter((r) => r.includes('test/pairing'));
  assert.equal(one.length, 1, 'one step for crypto, helper and package');
  assert.equal(two.length, 1, 'one step for pairing');
  assert.ok(!two[0].includes('test/crypto'), 'pairing runs apart');
  assert.match(two[0], /--test-concurrency=1/);
  for (const r of [one[0], two[0]]) {
    assert.ok(r.includes('release/public-subset.txt'), 'the step reads the data file');
    assert.ok(r.includes('--test-skip-pattern'), 'the step passes the skip patterns');
  }
});

test('S238 the template does not repeat a name of release/public-subset.txt: no excluded file and no skip pattern in its text', () => {
  const subset = parseSubset(read('release/public-subset.txt'));
  assert.ok(subset.exclude.length >= 15, 'the list has the 15 files of the verified command');
  const text = WORKFLOW();
  for (const { file } of subset.exclude) assert.ok(!text.includes(path.basename(file, '.test.mjs')), file);
  for (const { pattern } of subset.skips) assert.ok(!text.includes(pattern), pattern);
});

// What the steps hand to `node`: a fake `node` records every `--test` call (one line per argument, `---` between calls) and runs the real node otherwise.
function withFakeBin(fn) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'stow-wf-'));
  try { return fn(tmp); } finally { rmSync(tmp, { recursive: true, force: true }); }
}

function recordNodeCalls(stepRun, cwd = HELPER) {
  return withFakeBin((tmp) => {
    const bin = path.join(tmp, 'bin');
    mkdirSync(bin);
    const log = path.join(tmp, 'node.log');
    writeFileSync(path.join(bin, 'node'), `#!/bin/sh\nif [ "$1" = "--test" ] || [ "\${1#--test}" != "$1" ]; then\n  for a in "$@"; do printf '%s\\n' "$a" >> "${log}"; done\n  echo --- >> "${log}"\n  exit 0\nfi\nexec "${process.execPath}" "$@"\n`);
    chmodSync(path.join(bin, 'node'), 0o755);
    const r = spawnSync('bash', ['-e', '-c', stepRun], { cwd, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: tmp, RUNNER_TEMP: tmp } });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.ok(existsSync(log), 'node --test was called');
    return readFileSync(log, 'utf8').split('---\n').filter((c) => c.trim() !== '').map((c) => c.trim().split('\n'));
  });
}

const testFiles = (group, excluded) => readdirSync(path.join(HELPER, 'test', group)).filter((n) => n.endsWith('.test.mjs')).map((n) => `${group}/${n}`).filter((f) => !excluded.has(f));
const normalize = (arg) => path.posix.normalize(arg.replace(/^\.\//, '').replace(/^test\//, ''));

function operandsAndPatterns(calls) {
  const files = new Set(); const patterns = []; const concurrency = [];
  for (const args of calls) {
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '--test-skip-pattern') { patterns.push(args[++i]); continue; }
      if (a.startsWith('--test-skip-pattern=')) { patterns.push(a.slice('--test-skip-pattern='.length)); continue; }
      if (a.startsWith('--test-concurrency=')) { concurrency.push([a, args]); continue; }
      if (a.startsWith('-')) continue;
      if (/\.mjs$/.test(a)) files.add(normalize(a));
    }
  }
  return { files, patterns, concurrency };
}

test('S238 step 1 hands node every test file of crypto, helper and package that is present and not excluded, and the skip patterns of the list', () => {
  const subset = parseSubset(read('release/public-subset.txt'));
  const excluded = new Set(subset.exclude.map((e) => e.file));
  const step = stepsOf(jobsOf(WORKFLOW()).test).map(runOf).find((r) => r.includes('test/crypto'));
  assert.ok(step, 'step 1 exists');
  const { files, patterns } = operandsAndPatterns(recordNodeCalls(step));
  const want = new Set(['crypto', 'helper', 'package'].flatMap((g) => testFiles(g, excluded)));
  assert.deepEqual([...files].sort(), [...want].sort());
  assert.deepEqual(new Set(patterns.flatMap((p) => p.split('|'))), new Set(subset.skips.map((s) => s.pattern)));
});

test('S238 step 2 hands node every test file of pairing that is present and not excluded (the mutant table included), one file at a time (--test-concurrency=1), with the skip patterns', () => {
  const subset = parseSubset(read('release/public-subset.txt'));
  const excluded = new Set(subset.exclude.map((e) => e.file));
  const step = stepsOf(jobsOf(WORKFLOW()).test).map(runOf).find((r) => r.includes('test/pairing'));
  assert.ok(step, 'step 2 exists');
  const calls = recordNodeCalls(step);
  const { files, patterns, concurrency } = operandsAndPatterns(calls);
  const want = new Set(testFiles('pairing', excluded));
  assert.ok(want.has('pairing/mutant_table.test.mjs'));
  assert.deepEqual([...files].sort(), [...want].sort());
  assert.ok(!files.has('pairing/t4_pairing_turns.test.mjs'), 'the excluded file is not run');
  assert.equal(concurrency.length, calls.length, 'every node --test call of step 2 has --test-concurrency=1');
  assert.ok(concurrency.every(([a]) => a === '--test-concurrency=1'));
  assert.deepEqual(new Set(patterns.flatMap((p) => p.split('|'))), new Set(subset.skips.map((s) => s.pattern)));
});

test('S238 the selection follows the data file: one more `exclude` line removes that file from the call, and one more `skip` line adds its pattern (run in a copy of the helper folder)', () => {
  const step = stepsOf(jobsOf(WORKFLOW()).test).map(runOf).find((r) => r.includes('test/crypto'));
  withFakeBin((tmp) => {
    const copy = path.join(tmp, 'helper');
    mkdirSync(path.join(copy, 'release'), { recursive: true });
    symlinkSync(path.join(HELPER, 'test'), path.join(copy, 'test'));
    const orig = read('release/public-subset.txt');
    writeFileSync(path.join(copy, 'release/public-subset.txt'), `${orig.replace(/\n?$/, '\n')}exclude crypto/bytes.test.mjs | control line of a test\nskip control only xyz | control line of a test\n`);
    const { files, patterns } = operandsAndPatterns(recordNodeCalls(step, copy));
    assert.ok(!files.has('crypto/bytes.test.mjs'), 'the added exclude line takes effect');
    assert.ok(files.has('crypto/enc.test.mjs'));
    assert.ok(patterns.join('|').includes('control only xyz'), 'the added skip line takes effect');
  });
});

// ---------------------------------------------------------------- the publish jobs

const PUBLISH_JOBS = { publish: 'apps/stow/helper', 'publish-stow-mpc': 'apps/stow/helper/stubs/stow-mpc' };

for (const [job, dir] of Object.entries(PUBLISH_JOBS)) {
  test(`S241 ${job}: hosted runner, needs test, environment release, id-token write, a timeout, and stages ${dir} with provenance and nothing else`, () => {
    const body = jobsOf(WORKFLOW())[job];
    assert.ok(body, `job ${job} exists`);
    assert.match(body, /^ {4}needs: test\s*$/m);
    assert.match(body, /^ {4}environment: release\s*$/m);
    assert.match(body, /^ {4}timeout-minutes: \d+\s*$/m);
    assert.match(body, /^ {6}id-token: write\s*$/m);
    const staging = stepsOf(body).filter((s) => /npm stage publish/.test(runOf(s)));
    assert.equal(staging.length, 1, 'one staging step');
    assert.match(staging[0], new RegExp(`working-directory: ${dir}\\s*(\\n|$)`));
    assert.equal(runOf(staging[0]).trim(), 'npm stage publish --provenance --access public');
    assert.ok(!/node --test|npm (run )?test/.test(body), 'no repository test code with the token (S181)');
  });

  test(`S238 ${job}: ONE step holds the integrity of npm 11.15.0 and installs the CLI from that checked tarball; it comes before the staging`, () => {
    const body = jobsOf(WORKFLOW())[job];
    const steps = stepsOf(body);
    const iCheck = steps.findIndex((s) => s.includes(NPM_INTEGRITY));
    const iStage = steps.findIndex((s) => /npm stage publish/.test(runOf(s)));
    assert.ok(iCheck >= 0, 'a step holds the integrity string');
    assert.ok(iCheck < iStage, 'the check comes before the staging');
    assert.equal(steps.filter((s) => /npm install (-g|--global)/.test(runOf(s))).length, 1, 'one global install in the job');
    assert.match(runOf(steps[iCheck]), /npm install (-g|--global)[^\n]*\.tgz/, 'the install is in the step of the check and installs a .tgz');
    assert.ok(!/npm install (-g|--global)[^\n]*npm@/.test(body), 'the CLI is installed from the checked tarball, not from the registry by name');
  });
}

test('S241 only the stage job of stow-mcp removes the field private; the stub is not private', () => {
  const jobs = jobsOf(WORKFLOW());
  assert.match(jobs.publish, /npm pkg delete private/);
  for (const j of ['publish-stow-mpc']) {
    assert.equal(typeof jobs[j], 'string', `job ${j} exists`);
    assert.ok(!/npm pkg delete private|\bprivate\b/.test(jobs[j]), j);
  }
});

// The integrity step, run for real with a fake `npm`. The fake: `pack` writes npm-11.15.0.tgz (into --pack-destination or the current folder) and
// prints its name, `install` and every other call is recorded, `view` fails (the step must not trust the registry for the hash).
function runIntegrityStep(job, junk, replaceConstantBy) {
  return withFakeBin((tmp) => {
    const steps = stepsOf(jobsOf(WORKFLOW())[job]);
    const step = steps.find((s) => s.includes(NPM_INTEGRITY));
    let script = runOf(step);
    if (replaceConstantBy) script = script.replaceAll(NPM_INTEGRITY, replaceConstantBy);
    const bin = path.join(tmp, 'bin'); mkdirSync(bin);
    const work = path.join(tmp, 'work'); mkdirSync(work);
    const log = path.join(tmp, 'npm.log');
    writeFileSync(path.join(tmp, 'junk.tgz'), junk);
    writeFileSync(path.join(bin, 'npm'), `#!/bin/sh
printf '%s\\n' "$*" >> "${log}"
case "$1" in
  pack)
    dest="."
    prev=""
    for a in "$@"; do
      case "$a" in --pack-destination=*) dest="\${a#--pack-destination=}";; esac
      [ "$prev" = "--pack-destination" ] && dest="$a"
      prev="$a"
    done
    cp "${path.join(tmp, 'junk.tgz')}" "$dest/npm-11.15.0.tgz"
    echo npm-11.15.0.tgz ;;
  view) exit 1 ;;
  *) exit 0 ;;
esac
`);
    chmodSync(path.join(bin, 'npm'), 0o755);
    const r = spawnSync('bash', ['-e', '-c', script], { cwd: work, encoding: 'utf8', env: { PATH: `${bin}:${process.env.PATH}`, HOME: tmp, RUNNER_TEMP: tmp } });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [];
    return { r, calls, work };
  });
}

for (const job of Object.keys(PUBLISH_JOBS)) {
  test(`S238 ${job}: the integrity step stops with a failure on a tarball whose hash is not the constant, and installs nothing`, () => {
    const { r, calls } = runIntegrityStep(job, 'this is not the npm tarball\n');
    assert.notEqual(r.status, 0, `the step must fail: ${r.stdout}${r.stderr}`);
    assert.deepEqual(calls.filter((c) => /^(install|i|add)\b/.test(c)), [], 'no install before the check passes');
    assert.ok(calls.some((c) => /^pack\b.*npm@11\.15\.0/.test(c)), 'it fetched npm@11.15.0 with npm pack');
  });

  test(`S238 ${job}: the integrity step passes when the tarball has the hash of the constant and installs exactly that file (a global install of the .tgz)`, () => {
    const junk = 'a stand-in for the npm tarball\n';
    const own = `sha512-${createHash('sha512').update(junk).digest('base64')}`;
    const { r, calls } = runIntegrityStep(job, junk, own);
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    const installs = calls.filter((c) => /^(install|i)\b/.test(c));
    assert.equal(installs.length, 1);
    assert.match(installs[0], /(-g|--global)/);
    assert.match(installs[0], /npm-11\.15\.0\.tgz/);
    assert.ok(!/npm@/.test(installs[0]), 'not installed by name from the registry');
  });
}

test('S99 S238 the pinned actions stay the two that were checked as valid: checkout 11bd7190 (v4.2.2) and setup-node 49933ea5 (v4.4.0), in every job', () => {
  const uses = [...WORKFLOW().matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
  assert.equal(uses.length, 6, 'checkout and setup-node in each of the three jobs');
  const allowed = new Set(['actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683', 'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020']);
  assert.deepEqual(uses.filter((u) => !allowed.has(u)), []);
});

test('S99 S238 the workflow keeps its pinned actions, the Node 22.14.0 and the stage-only publishing: no npm publish without stage, no token', () => {
  const t = WORKFLOW();
  assert.ok(!/npm publish/.test(t), 'only `npm stage publish`');
  assert.ok(!/NODE_AUTH_TOKEN|secrets\./.test(t));
  const versions = [...t.matchAll(/node-version:\s*["']?([0-9.x]+)["']?/g)].map((m) => m[1]);
  assert.equal(versions.length, 3, 'every job sets its Node');
  for (const v of versions) assert.equal(v, '22.14.0');
});
