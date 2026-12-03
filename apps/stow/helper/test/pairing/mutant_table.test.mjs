// A mutation test of the checkers themselves (spec 6 test kit, verifier-first): ReferenceHelper (support/ref_helper.mjs) has named
// defects. For EVERY defect this file names the test file(s) that must fail when the defect is built into the machine behind the
// name `real` (STOW_HELPER_UNDER_TEST=ref with STOW_HELPER_MUTANT=<name>, support/harness.mjs). The test runs those files in a child
// `node --test` and requires a failure; one control run per file without the defect requires a pass, so that a broken child setup
// cannot count as a kill. A defect that is added to ReferenceHelper without a row here fails the first test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HELPER_DIR = path.resolve(HERE, '../..');

// the S26 simulator, case (f) only and with fewer runs, kills fpPFromFrame by judge B
const SIM = { file: 'attack_sim.test.mjs', env: { STOW_SIM_RUNS: '1500' }, pattern: /case \(f\)/.source };

/** mutant -> { rule, killers: test files of this folder, equivalent: why no test can kill it } */
export const MUTANTS = {
  fpPFromFrame: { rule: 'S109, S26', killers: ['helper_rows.test.mjs', SIM] },
  skipMac0: { rule: 'S23, S30, S143', killers: ['helper_rows.test.mjs', 'helper_reveal.test.mjs', 'helper_matrix.test.mjs', 'helper_reverse.test.mjs'] },
  burnOnBadMac: { rule: 'S23, S30 (a bad hello must not burn the secret)', killers: ['helper_rows.test.mjs', 'helper_reveal.test.mjs', 'helper_reverse.test.mjs'] },
  noBurn: { rule: 'S21, S28', killers: ['helper_rows.test.mjs', 'helper_reveal.test.mjs', 'helper_matrix.test.mjs', 'helper_reverse.test.mjs'] },
  constantNh: { rule: 'S112', killers: ['helper_rows.test.mjs', 'helper_reveal.test.mjs'] },
  writeBeforeDone: { rule: 'S36, S46b I3, S144', killers: ['order_checker.test.mjs', 'helper_human.test.mjs', 'helper_matrix.test.mjs'] },
  confirmOnAllowAlone: { rule: 'S31q, S46b I1, S144', killers: ['order_checker.test.mjs', 'helper_human.test.mjs', 'helper_matrix.test.mjs'] },
  noChallengedCap: { rule: 'S29', killers: ['helper_pool.test.mjs'] },
  plainEviction: { rule: 'S29, S143', killers: ['helper_pool.test.mjs'] },
  // v1.4: the killers are the FAST pool tests, which fail by an assertion (the squatter rows of the same file run for ever against this defect, because the pool never shrinks: that is a timeout, not a kill)
  releaseOnTlsResult: { rule: 'S29, S38, M37', killers: [{ file: 'helper_pool.test.mjs', pattern: 'S29 HelperPairing|M37 HelperPairing' }] },
  countRepeats: { rule: 'S42 (distinct wrong values only)', killers: ['helper_human.test.mjs'] },
  countMalformed: { rule: 'S42 (malformed entries are not counted)', killers: ['helper_human.test.mjs', 'helper_matrix.test.mjs'] },
  human120: { rule: 'S31q, S46b, P35 (the human window is 300 s, not the old 120 s)', killers: ['helper_human.test.mjs', 'helper_rows.test.mjs'] },
  pending10: { rule: 'S46, S46b, P38 (the done wait is 20 s, not the old 10 s)', killers: ['helper_human.test.mjs'] },
  rethrow: { rule: '-', killers: [], equivalent: 'it only changes what happens when the machine throws, and the reference machine never throws: no behaviour to kill' },
};

const norm = (k) => (typeof k === 'string' ? { file: k, env: {}, pattern: null } : { env: {}, pattern: null, ...k });

function runChild(k, mutant) {
  const args = ['--test', '--test-concurrency=1', '--test-reporter=tap']; // TAP on every Node: the default reporter of a child that is not a terminal prints 'ℹ fail N' since Node 24, not '# fail N'
  if (k.pattern) args.push(`--test-name-pattern=${k.pattern}`);
  args.push(path.join(HERE, k.file));
  const env = { ...process.env, ...k.env, STOW_HELPER_UNDER_TEST: 'ref' };
  delete env.NODE_TEST_CONTEXT; // a child that inherits it would not run as a test runner
  delete env.STOW_HELPER_MUTANT;
  if (mutant) env.STOW_HELPER_MUTANT = mutant;
  const r = spawnSync(process.execPath, args, { cwd: HELPER_DIR, env, encoding: 'utf8', timeout: 540000, maxBuffer: 64 * 1024 * 1024 });
  return { status: r.status, signal: r.signal, timedOut: r.error?.code === 'ETIMEDOUT', out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

/** A kill is a test that FAILED (an assertion or a thrown check). A child that was stopped by the 540 s limit, by a signal, or by the runner's own timeout is NOT a kill: it only proves that the run did not end. */
function assertKilled(r, label) {
  assert.ok(!r.timedOut && r.signal === null && r.status !== null, `${label}: the child was stopped (timeout or signal), which is not a kill:\n${r.out.slice(-1500)}`);
  assert.notEqual(r.status, 0, `${label}: no failure`);
  const failed = /^# fail (\d+)/m.exec(r.out);
  assert.ok(failed && Number(failed[1]) > 0, `${label}: the child ended with no failed test:\n${r.out.slice(-1500)}`);
  assert.match(r.out, /^# cancelled 0/m, `${label}: a test was cancelled (not a kill)`);
  assert.ok(!/testTimeoutFailure|cancelledByParent/.test(r.out), `${label}: a test timed out (not a kill)`);
}

test('the table names every defect of ReferenceHelper (a defect without a row, or a row without a defect, fails)', () => {
  const src = fs.readFileSync(path.join(HERE, 'support/ref_helper.mjs'), 'utf8');
  const names = new Set([...src.matchAll(/this\.mut\.(\w+)/g)].map((m) => m[1]));
  assert.deepEqual([...names].sort(), Object.keys(MUTANTS).sort());
  for (const [name, row] of Object.entries(MUTANTS)) {
    assert.ok(row.killers.length > 0 || row.equivalent, `${name}: no killer and no reason`);
    for (const k of row.killers.map(norm)) assert.ok(fs.existsSync(path.join(HERE, k.file)), `${name}: ${k.file} does not exist`);
  }
});

test('attack_sim.test.mjs holds a self-check for each of the four simulator mutations of spec 6 (pin, fpP binding, phone macH check, K without s)', () => {
  const sim = fs.readFileSync(path.join(HERE, 'attack_sim.test.mjs'), 'utf8');
  for (const needle of ['pin: false', 'fpPBinding: false', 'macHCheck: false', 'kNoS: true']) assert.ok(sim.includes(needle), `attack_sim.test.mjs has no self-check for ${needle}`);
});

const controlled = new Set();
for (const [name, row] of Object.entries(MUTANTS)) {
  if (row.equivalent) continue;
  test(`mutant ${name} (${row.rule}) is killed by ${row.killers.map((k) => norm(k).file).join(', ')}`, { timeout: 1800000 }, () => {
    for (const k of row.killers.map(norm)) {
      const key = `${k.file}|${k.pattern}`;
      if (!controlled.has(key)) {
        const control = runChild(k, null);
        assert.equal(control.status, 0, `control run of ${k.file} against the correct reference machine failed:\n${control.out.slice(-2000)}`);
        controlled.add(key);
      }
      const r = runChild(k, name);
      assert.notEqual(r.status, 0, `${k.file} does NOT fail with the defect ${name} built in: the checker would let it pass`);
      assertKilled(r, `${k.file} with the defect ${name}`);
    }
  });
}
