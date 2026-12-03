// S26: the MITM / attack simulator against the real HelperPairing, with an independent phone double and an attacker
// (support/attack_sim.mjs). 10,000 seeded runs per case, cases (a) to (g) of S26. Pass = no run ends with the helper holding a
// pairing for anyone but the phone that scanned its QR, or a phone holding a pairing with another helper.
// "Successful attack" is the four-judge definition at the top of support/attack_sim.mjs (spec 6, S26): A the phone accepts a proof
// no helper machine made for it, B the helper accepts a reveal no phone made for that connection, C the phone writes a pairing on a
// confirm no helper machine made for it, D the helper stores another phone's fingerprint.
// The self-check runs the same simulator on reference machines with ONE layer removed in both parties (mutations 1 to 4 of spec 6:
// the phone's pin; the fpP binding; the phone's macH check; K without s) and requires that the simulator finds the attack in the
// case where that layer matters. mutant_table.test.mjs lists, for every defect of the reference helper, the file that kills it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { simulateMany, simulate } from './support/attack_sim.mjs';

const RUNS = Number(process.env.STOW_SIM_RUNS ?? 10000);
const SEED = process.env.STOW_TEST_SEED ?? 'stow-link-sim';

for (const caseId of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) {
  const what = {
    a: 'the attacker knows nothing', b: 'the attacker knows the QR text', c: 'the attacker knows the QR text and relays', d: 'a leaked helper key of ANOTHER pairing',
    e: 'relay between two different QR sessions', f: 'the helper key of THIS pairing but no QR (scenario L)', g: 'one helper certificate in two sessions with different secrets (scenario O)',
  }[caseId];
  test(`S26 simulator case (${caseId}) ${what}: ${RUNS} seeded runs against the real HelperPairing, zero successful pairings with the attacker`, { timeout: 600000 }, (t) => {
    t.diagnostic(`seed=${SEED}/${caseId}/<run> runs=${RUNS}`);
    const r = simulateMany({ kind: 'real', caseId, runs: RUNS, seedBase: SEED });
    assert.equal(r.attacks, 0, `ATTACK in run ${r.first?.run} (seed ${r.first?.seed}): ${r.first?.what}`);
    assert.equal(r.runs, RUNS);
    // the simulator must have reached the interesting states: challenges were issued, and in case (a) honest pairings really completed
    assert.ok(r.challenged >= RUNS * 0.2, `only ${r.challenged} runs got a challenge`);
    if (caseId === 'a') {
      assert.ok(r.waited >= RUNS * 0.03, `only ${r.waited} runs reached the human steps`);
      assert.ok(r.wrote >= RUNS * 0.01, `only ${r.wrote} runs completed an honest pairing`);
    }
  });
}

test('S26 simulator: a run is a function of its seed (the same seed gives the same attack-free result and the same counters)', () => {
  const a = simulateMany({ kind: 'real', caseId: 'f', runs: 200, seedBase: 'determinism' });
  const b = simulateMany({ kind: 'real', caseId: 'f', runs: 200, seedBase: 'determinism' });
  assert.deepEqual(a, b);
  assert.equal(simulate({ kind: 'real', caseId: 'b', seed: 'one' }), simulate({ kind: 'real', caseId: 'b', seed: 'one' }));
});

// ---------------------------------------------------------------- self-check: deliberately broken doubles must be caught
test('S26 self-check: the reference machine with all layers passes the simulator in every case (3,000 runs each)', () => {
  for (const caseId of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) {
    const r = simulateMany({ kind: 'ref', caseId, runs: 3000, seedBase: 'selfcheck-full' });
    assert.equal(r.attacks, 0, `case ${caseId}: ${r.first?.what}`);
  }
});

test('S26 self-check mutation 1: without the phone\'s pin on fpH the simulator finds the attack in case (b) and in case (c)', () => {
  for (const caseId of ['b', 'c']) {
    const r = simulateMany({ kind: 'ref', profile: { pin: false }, caseId, runs: RUNS, seedBase: 'selfcheck-nopin', stopAtFirst: true });
    assert.ok(r.attacks >= 1, `case (${caseId}): the missing pin was not found in ${r.runs} runs`);
  }
});

test('S26 self-check mutation 2: without fpP in the MACs and the code (both parties built that way) the simulator finds the attack in case (f)', () => {
  const r = simulateMany({ kind: 'ref', profile: { fpPBinding: false }, caseId: 'f', runs: RUNS, seedBase: 'selfcheck-nofpp', stopAtFirst: true });
  assert.ok(r.attacks >= 1, `the missing fpP binding was not found in ${r.runs} runs`);
  assert.match(r.first.what, /judge (B|D)/, 'found by the helper-side judges');
});

test('S26 self-check: the layers the simulator can NOT kill are the ones the spec pins elsewhere (commitment, method byte, macP check): removing the fpP binding is invisible in cases without a relay holding the helper key', () => {
  const r = simulateMany({ kind: 'ref', profile: { fpPBinding: false }, caseId: 'a', runs: 2000, seedBase: 'selfcheck-nofpp-a' });
  assert.equal(r.attacks, 0, 'case (a) cannot show the missing binding (the attacker has no helper key and no QR)');
});

test('S26 self-check mutation 3: without the phone\'s macH check the simulator finds the attack in case (f), by judge A (a proof no helper machine made)', () => {
  const r = simulateMany({ kind: 'ref', profile: { macHCheck: false }, caseId: 'f', runs: RUNS, seedBase: 'selfcheck-nomach', stopAtFirst: true });
  assert.ok(r.attacks >= 1, `the missing macH check was not found in ${r.runs} runs`);
  assert.match(r.first.what, /judge A/);
});

test('S26 self-check mutation 4: with K computed without s (both parties built that way) the simulator finds the attack in case (f), by judge A and, with A switched off, by judge C', () => {
  const a = simulateMany({ kind: 'ref', profile: { kNoS: true }, caseId: 'f', runs: RUNS, seedBase: 'selfcheck-nos', stopAtFirst: true });
  assert.ok(a.attacks >= 1, `K without s was not found in ${a.runs} runs`);
  assert.match(a.first.what, /judge A/);
  const c = simulateMany({ kind: 'ref', profile: { kNoS: true }, caseId: 'f', runs: RUNS, seedBase: 'selfcheck-nos', stopAtFirst: true, skipJudges: ['A'] });
  assert.ok(c.attacks >= 1, 'judge C alone did not find K without s');
  assert.match(c.first.what, /judge C/);
});

test('S26 self-check mutation 1 and 2 are also seen by the new judges (a pin that is missing gives a proof no helper machine made; a missing fpP binding gives a reveal accepted for another certificate)', () => {
  const pin = simulateMany({ kind: 'ref', profile: { pin: false }, caseId: 'b', runs: RUNS, seedBase: 'selfcheck-nopin', stopAtFirst: true, skipJudges: [] });
  assert.match(pin.first.what, /judge [ABC]/);
  const bind = simulateMany({ kind: 'ref', profile: { fpPBinding: false }, caseId: 'f', runs: RUNS, seedBase: 'selfcheck-nofpp', stopAtFirst: true });
  assert.match(bind.first.what, /judge [ABD]/);
});

test('S109 S26 self-check: a helper that reads fpP from a frame field (the attacker adds the real phone\'s fpP to relayed frames) is found in case (f) by judge B', () => {
  const r = simulateMany({ kind: 'fpPFromFrame', caseId: 'f', runs: RUNS, seedBase: 'selfcheck-fppframe', stopAtFirst: true });
  assert.ok(r.attacks >= 1, `fpP taken from a frame was not found in ${r.runs} runs`);
  assert.match(r.first.what, /judge B/);
});

test('S26 the judges raise no false alarm: the reference machine with every layer passes all seven cases (1,500 runs each)', () => {
  for (const caseId of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) {
    const r = simulateMany({ kind: 'ref', caseId, runs: 1500, seedBase: 'judges-clean' });
    assert.equal(r.attacks, 0, `case ${caseId}: ${r.first?.what}`);
  }
});
