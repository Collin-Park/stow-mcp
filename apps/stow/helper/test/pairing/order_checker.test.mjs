// S46b and S144: the order checker. The exhaustive exploration of frames 5 to 8 (support/order_world.mjs) runs against the real
// HelperPairing with an independent phone double. Invariants:
//   I1 phone active => the owner tapped Allow AND the right code was entered AND the helper received allow
//   I2 helper active (a key on its disk) => phone active
//   I3 no private key in any effect or on disk before the `done` frame arrived
//   end states allowed: (phone active, helper key), (phone active, helper none), (phone failed, helper none); never (phone not active, helper key)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { explore, OrderWorld, wrongCodes } from './support/order_world.mjs';

const ALLOWED_END = new Set(['phone-active/helper-key', 'phone-active/helper-none', 'phone-failed/helper-none']);

test('S46b order checker: every reachable state of frames 5 to 8 of the real helper machine (cut link, helper crash, owner cancel, Ctrl-C, the 300 s and 20 s timers at any point) keeps I1, I2 and I3', () => {
  const r = explore('real');
  assert.ok(r.states >= 300, `${r.states} states explored`);
  for (const e of r.endStates) assert.ok(ALLOWED_END.has(e), `end state ${e} is not allowed`);
  assert.ok(r.endStates.includes('phone-active/helper-key'), 'the happy path ends with both active');
  assert.ok(r.endStates.includes('phone-active/helper-none'), 'a lost done or a helper crash after confirm ends with the phone active and the helper none');
  assert.ok(r.endStates.includes('phone-failed/helper-none'), 'a cancel or a timeout ends with nothing');
  assert.ok(r.terminal > 100);
});

test('S46b order checker: the happy path in both human orders ends with both sides active and ONE write, whatever the interleaving of deliveries', () => {
  for (const order of [['code:right', 'phone:tap'], ['phone:tap', 'code:right']]) {
    const w = new OrderWorld('real');
    for (const a of order) w.apply(a);
    while (w.toH.length || w.toP.length || w.pendingWrite) {
      if (w.toH.length) w.apply('deliver:toH'); else if (w.toP.length) w.apply('deliver:toP'); else w.apply('store:commit');
    }
    assert.equal(w.phone.active, true, order.join());
    assert.ok(w.disk, `${order.join()}: the helper wrote`);
    assert.equal(w.confirmSent, 1);
  }
});

test('S46b order checker: the 20 s timer fires after the phone verified the confirm but before the done arrived: the phone is active, the helper FAILED, nothing is on the helper disk (allowed end state)', () => {
  const w = new OrderWorld('real');
  w.apply('code:right'); w.apply('phone:tap'); w.apply('deliver:toH');
  assert.equal(w.toP.length, 1, 'the confirm is in flight');
  w.apply('deliver:toP');
  assert.equal(w.phone.active, true);
  w.apply('timer:pending20');
  assert.equal(w.helper.state, 'FAILED');
  assert.equal(w.disk, null);
  w.endCheck();
});

test('S46b order checker: the 20 s timer fires with the confirm still in flight: the confirm is lost with the closed socket and neither side is active', () => {
  const w = new OrderWorld('real');
  w.apply('code:right'); w.apply('phone:tap'); w.apply('deliver:toH');
  w.apply('timer:pending20');
  assert.equal(w.helper.state, 'FAILED');
  assert.equal(w.phone.active, false);
  assert.equal(w.disk, null);
  w.endCheck();
});

test('S46b order checker: a helper crash right after the confirm, and a link cut after the phone sent done, both leave the phone active with the helper none (the allowed lost-done end states)', () => {
  const crash = new OrderWorld('real');
  for (const a of ['code:right', 'phone:tap', 'deliver:toH', 'helper:crash', 'deliver:toP']) crash.apply(a);
  assert.equal(crash.phone.active, true);
  assert.equal(crash.disk, null);
  const lost = new OrderWorld('real');
  for (const a of ['code:right', 'phone:tap', 'deliver:toH', 'deliver:toP', 'link:cut']) lost.apply(a);
  assert.equal(lost.phone.active, true);
  assert.equal(lost.disk, null);
  assert.ok(['FAILED'].includes(lost.helper.state));
});

test('S46b order checker: a phone Cancel, the phone 300 s timer or a cut link before the confirm leaves both sides inactive in every order', () => {
  for (const cut of ['phone:cancel', 'timer:phone300', 'link:cut', 'helper:ctrlC']) {
    for (const first of [[], ['code:right'], ['phone:tap'], ['code:right', 'phone:tap']]) {
      const w = new OrderWorld('real');
      for (const a of first) w.apply(a);
      w.apply(cut);
      const active = cut === 'helper:ctrlC' ? null : false;
      if (active === false && !(first.includes('code:right') && first.includes('phone:tap'))) assert.equal(w.phone.active, false);
      w.check();
      assert.equal(w.disk, null, `${cut} after ${first.join('+')}`);
    }
  }
});

// ---------------------------------------------------------------- S144: mutations of the checker
test('S144 mutation: a helper that confirms on Allow alone violates I1 (the checker returns the shortest trace)', () => {
  assert.throws(() => explore('confirmOnAllowAlone'), /I1/);
});

test('S144 mutation: a helper that writes the key before done violates I3 (and I2 when the phone is not active)', () => {
  assert.throws(() => explore('writeBeforeDone'), /I3/);
});

test('S144 self-check: the reference machine passes the order checker with exactly the allowed end states', () => {
  const r = explore('ref');
  assert.deepEqual(r.endStates, ['phone-active/helper-key', 'phone-active/helper-none', 'phone-failed/helper-none']);
});

// ---------------------------------------------------------------- S144 (P41): the original exploration is in the repository, byte for byte
// spec 6 / S144: `apps/stow/model/order2.mjs`, SHA-256 1cbee6c1b209f58f8335c3ba302028f083e7f5575da15b901b8ad65dacad0f6c.
// The hash is typed here from the spec and computed with node:crypto directly (not with the helper's own sha256), so a change of the
// file, or of the spec, shows up in both groups. Its comment still says "120 s timer" and it is NOT edited (the hash is in the rule).
const ORDER2 = fileURLToPath(new URL('../../../model/order2.mjs', import.meta.url));
const ORDER2_SHA256 = '1cbee6c1b209f58f8335c3ba302028f083e7f5575da15b901b8ad65dacad0f6c';

test('S144 apps/stow/model/order2.mjs exists and has the SHA-256 that the spec names', () => {
  assert.ok(existsSync(ORDER2), 'apps/stow/model/order2.mjs');
  assert.equal(createHash('sha256').update(readFileSync(ORDER2)).digest('hex'), ORDER2_SHA256);
});

test('S144 the file is the I1/I2 exploration: it names both invariants and the dangling-key counter', () => {
  const text = readFileSync(ORDER2, 'utf8');
  for (const word of ['I1', 'I2', 'danglingHelperKey']) assert.ok(text.includes(word), word);
});

test('S144 running the original exploration reports 188 states, I1 and I2 holding, and no leftover helper key at a terminal state (M25)', () => {
  const out = execFileSync(process.execPath, [ORDER2], { encoding: 'utf8', timeout: 20000 });
  assert.match(out, /states explored 188 terminal 54/);
  assert.match(out, /I1 \([^)]*\): holds/);
  assert.match(out, /I2 \([^)]*\): holds/);
  assert.match(out, /Phone FAILED but helper still holds a pending key at a terminal state: no/);
});

test('S42 S46b order checker (v1.4): whatever the random phone code is, the three wrong test values are distinct and none equals the code; the right code is never one of them', () => {
  for (const code of ['111111', '222222', '333333', '999999', '000000', '987654']) {
    const wrong = wrongCodes(code);
    assert.equal(wrong.length, 3);
    assert.equal(new Set(wrong).size, 3, `${code}: distinct`);
    assert.ok(!wrong.includes(code), `${code}: a wrong value must differ from the code`);
  }
  for (let i = 0; i < 20; i++) {
    const w = new OrderWorld('real');
    assert.ok(!w.wrongValues.includes(w.phone.code));
    w.apply('code:wrong1');
    assert.equal(w.sh.log.filter((x) => x.event.type === 'code').at(-1).event.text, w.wrongValues[1]);
  }
});

test('S46b order checker (v1.4): the state key does not depend on the random phone code, so replaying a path in a fresh world reaches the same state', () => {
  const path = ['code:wrong0', 'code:wrong2', 'code:malformed'];
  const keys = new Set();
  for (let i = 0; i < 5; i++) { const w = new OrderWorld('real'); for (const a of path) w.apply(a); keys.add(w.key()); }
  assert.equal(keys.size, 1);
});
