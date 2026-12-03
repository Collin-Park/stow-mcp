// HelperPairing: the human steps and everything after them: WAIT_HUMAN, PENDING, PAIRED, TESTED/UNTESTED, records, texts.
// Rules: S31q, S40, S42, S46 (helper half), S36 (memory only until done), S110. The order checker is in order_checker.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, reachWaitHuman, sendTo, closes, printIds, of, phoneDouble, helloVia } from './support/harness.mjs';
import * as ref from '../crypto/support/ref.mjs';
import { C } from '../../src/constants.mjs';
import { ScriptedPhone } from './support/phone.mjs';

const REAL = 'real';
const finishes = (eff) => of(eff, 'finish').map((e) => e.outcome);

function wait(seed, o = {}) {
  const s = setup(REAL, seed, o);
  const r = reachWaitHuman(s.sh, s.phone, 1);
  return { ...s, ...r, allow: () => s.sh.frame(1, s.phone.tapAllow()), type: (t) => s.sh.code(t) };
}
const failedChecks = (w, eff, why) => {
  assert.equal(w.helper.state, 'FAILED', why);
  assert.ok(finishes(eff).includes('failed'), `${why}: finish(failed)`);
  assert.ok(of(eff, 'drop_secrets').length >= 1, `${why}: drop_secrets`);
  assert.deepEqual(of(w.sh.allEffects(), 'write_store'), [], `${why}: nothing was written`);
  assert.deepEqual(of(w.sh.allEffects(), 'send').filter((e) => e.frame.t === 'confirm'), [], `${why}: no confirm`);
  assert.equal(w.helper.snapshot().secretLive, false);
};

// ---------------------------------------------------------------- both human steps, either order
test('S31q S46 WAIT_HUMAN: right code first, then Allow: no confirm after the code alone; confirm = the confirm MAC after the second step; human300 cancelled, pending20 (20 s) started; nothing written', () => {
  const w = wait('human/code-then-allow');
  const eff1 = w.type(w.phone.code);
  assert.deepEqual(of(eff1, 'send'), [], 'the code alone sends nothing');
  assert.equal(w.helper.state, 'WAIT_HUMAN');
  assert.equal(w.helper.snapshot().codeOk, true);
  const eff2 = w.allow();
  const sends = of(eff2, 'send');
  assert.equal(sends.length, 1);
  assert.equal(sends[0].conn, 1);
  assert.equal(sends[0].frame.t, 'confirm');
  assert.deepEqual(sends[0].frame.mac, ref.confirm(w.phone.k, w.phone.fpP, w.phone.fpHseen, w.phone.nh, w.phone.np));
  assert.ok(eff2.some((e) => e.type === 'timer_cancel' && e.id === 'human300'));
  assert.ok(eff2.some((e) => e.type === 'timer_start' && e.id === 'pending20' && e.ms === 20000));
  assert.deepEqual(of(eff2, 'write_store'), [], 'memory only until done');
  assert.equal(w.helper.state, 'PENDING');
});

test('S31q S46 WAIT_HUMAN: Allow first, then the right code: the same single confirm after the second step', () => {
  const w = wait('human/allow-then-code');
  const eff1 = w.allow();
  assert.deepEqual(of(eff1, 'send'), [], 'allow alone sends nothing');
  assert.equal(w.helper.snapshot().allowSeen, true);
  assert.equal(w.helper.state, 'WAIT_HUMAN');
  const eff2 = w.type(w.phone.code);
  assert.equal(of(eff2, 'send').length, 1);
  assert.equal(of(eff2, 'send')[0].frame.t, 'confirm');
  assert.deepEqual(of(eff2, 'write_store'), []);
  assert.equal(w.helper.state, 'PENDING');
  assert.equal(w.sh.sends(1).filter((f) => f.t === 'confirm').length, 1, 'exactly one confirm in the whole run');
});

test('S31q S46 WAIT_HUMAN: either order, the phone double verifies the confirm, answers done, and the helper then writes the record once (PAIRED)', () => {
  for (const order of ['code-first', 'allow-first']) {
    const w = wait(`human/full-${order}`);
    const confirmEff = order === 'code-first' ? (w.type(w.phone.code), w.allow()) : (w.allow(), w.type(w.phone.code));
    const done = w.phone.onConfirm(sendTo(confirmEff, 1)[0]);
    assert.deepEqual(done, { t: 'done' });
    assert.equal(w.phone.active, true);
    const eff = w.sh.frame(1, done);
    assert.equal(w.helper.state, 'PAIRED');
    assert.equal(of(eff, 'write_store').length, 1);
    assert.ok(eff.some((e) => e.type === 'timer_cancel' && e.id === 'pending20'));
  }
});

test('S31q HelperPairing: a right code without Allow, or Allow without a right code, never confirms and ends FAILED at 300 s with nothing written', () => {
  const a = wait('human/only-code');
  a.type(a.phone.code);
  a.sh.advance(299999);
  assert.equal(a.helper.state, 'WAIT_HUMAN');
  const effA = (a.sh.advance(1), a.sh.effects('finish'));
  failedChecks(a, a.sh.allEffects(), 'code only');
  assert.ok(printIds(a.sh.allEffects()).includes('connect.failed_timeout'));
  void effA;
  const b = wait('human/only-allow');
  b.allow();
  b.sh.advance(300000);
  failedChecks(b, b.sh.allEffects(), 'allow only');
});

test('S31q S46 HelperPairing: three wrong codes then Allow, and Allow then three wrong codes, leave nothing active and nothing confirmed', () => {
  for (const order of ['wrong-then-allow', 'allow-then-wrong']) {
    const w = wait(`human/three-wrong-${order}`);
    if (order === 'allow-then-wrong') w.allow();
    const wrongs = ['111111', '222222', '333333'].map((x) => (x === w.phone.code ? '999999' : x));
    const effs = wrongs.map((c) => w.type(c));
    const last = effs[2];
    assert.deepEqual(closes(last).includes(1), true, 'the conn is closed at the third wrong code');
    assert.ok(printIds(last).includes('connect.failed_codes'));
    if (order === 'wrong-then-allow') { const eff = w.allow(); assert.deepEqual(of(eff, 'send'), []); }
    failedChecks(w, w.sh.allEffects(), order);
    assert.equal(w.sh.effects('finish').length, 1, 'exactly one finish');
  }
});

// ---------------------------------------------------------------- counting of codes (S31q, S42)
test('S31q S42 HelperPairing: wrong codes count by DISTINCT value: 5 repeats of one wrong value (also as 111 111 and 111-111) count once and print code_repeat; left = 2 then 1', () => {
  const w = wait('human/repeat');
  const wrong = w.phone.code === '111111' ? '222222' : '111111';
  const e1 = w.type(wrong);
  assert.deepEqual(of(e1, 'print').map((p) => [p.id, p.params]), [['connect.code_wrong', { left: 2 }]]);
  assert.equal(w.helper.snapshot().wrongCodes, 1);
  for (const again of [wrong, wrong, `${wrong.slice(0, 3)} ${wrong.slice(3)}`, `${wrong.slice(0, 3)}-${wrong.slice(3)}`, ` ${wrong} `]) {
    const e = w.type(again);
    assert.deepEqual(printIds(e), ['connect.code_repeat']);
    assert.deepEqual(closes(e), []);
  }
  assert.equal(w.helper.snapshot().wrongCodes, 1);
  assert.equal(w.helper.snapshot().attemptsLeft, 2);
  const second = wrong === '333333' ? '444444' : '333333';
  const e2 = w.type(second);
  assert.deepEqual(of(e2, 'print').map((p) => [p.id, p.params]), [['connect.code_wrong', { left: 1 }]]);
  assert.equal(w.helper.snapshot().attemptsLeft, 1);
  // the right code still wins with one attempt left
  w.allow();
  const e3 = w.type(w.phone.code);
  assert.equal(of(e3, 'send')[0].frame.t, 'confirm');
});

test('S42 HelperPairing: malformed entries (48291, 4829133, abc, empty, 12a456, tabs, 12 34) print code_malformed and are not counted, however many are typed', () => {
  const w = wait('human/malformed');
  for (let i = 0; i < 4; i++) {
    for (const bad of ['48291', '4829133', 'abc', '', '12a456', '\t', '12 34', '0000000', '１２３４５６']) {
      const eff = w.type(bad);
      assert.deepEqual(printIds(eff), ['connect.code_malformed'], JSON.stringify(bad));
      assert.deepEqual(closes(eff), []);
    }
  }
  assert.equal(w.helper.snapshot().wrongCodes, 0);
  assert.equal(w.helper.snapshot().attemptsLeft, 3);
  assert.equal(w.helper.state, 'WAIT_HUMAN');
  w.allow();
  assert.equal(of(w.type(w.phone.code), 'send')[0].frame.t, 'confirm');
});

test('S42 HelperPairing: 482913, "482 913", "482-913", " 482913 " and "4 8 2-9 1 3" style entries of the right code are all accepted', () => {
  const forms = [(c) => c, (c) => `${c.slice(0, 3)} ${c.slice(3)}`, (c) => `${c.slice(0, 3)}-${c.slice(3)}`, (c) => ` ${c} `, (c) => [...c].join(' '), (c) => `${c.slice(0, 2)}-${c.slice(2, 4)}-${c.slice(4)}`];
  forms.forEach((f, i) => {
    const w = wait(`human/forms/${i}`);
    w.allow();
    const eff = w.type(f(w.phone.code));
    assert.equal(of(eff, 'send')[0]?.frame.t, 'confirm', `form ${i}: ${f(w.phone.code)}`);
  });
});

test('S42 HelperPairing: a code with leading zeros is typed with its zeros ("000188" style); without them it is malformed and not counted', () => {
  let found = null;
  for (let i = 0; i < 400 && !found; i++) {
    const w = wait(`human/leading-zero/${i}`);
    if (w.phone.code.startsWith('0')) found = w;
  }
  assert.ok(found, 'a pairing with a leading-zero code exists within 400 seeds');
  const stripped = String(Number(found.phone.code));
  const eff = found.type(stripped);
  assert.deepEqual(printIds(eff), ['connect.code_malformed']);
  assert.equal(found.helper.snapshot().wrongCodes, 0);
  found.allow();
  assert.equal(of(found.type(found.phone.code), 'send')[0].frame.t, 'confirm');
});

test('S31q HelperPairing: after the right code every further code event (right, wrong or malformed) has no effect and counts nothing', () => {
  const w = wait('human/after-ok');
  w.type(w.phone.code);
  for (const more of [w.phone.code, '000000', 'abc', '123456']) assert.deepEqual(w.type(more), [], `code ${more} after the right one`);
  assert.equal(w.helper.snapshot().wrongCodes, 0);
  assert.equal(w.helper.state, 'WAIT_HUMAN');
  const eff = w.allow();
  assert.equal(of(eff, 'send')[0].frame.t, 'confirm');
  for (const more of [w.phone.code, '000000']) assert.deepEqual(w.type(more), [], 'in PENDING too');
});

test('S31q HelperPairing: a code typed before the proof (in LISTENING) changes nothing; the right code is still needed afterwards', () => {
  const s = setup(REAL, 'human/early-code');
  const eff = s.sh.code('123456');
  assert.deepEqual(of(eff, 'send'), []);
  assert.equal(s.helper.state, 'LISTENING');
  assert.equal(s.helper.snapshot().wrongCodes, 0);
  reachWaitHuman(s.sh, s.phone, 1);
  assert.equal(s.helper.snapshot().codeOk, false);
  assert.equal(s.helper.snapshot().wrongCodes, 0);
});

// ---------------------------------------------------------------- frames that end WAIT_HUMAN and PENDING
test('S31q S46 WAIT_HUMAN: a second allow, any other frame (hello, reveal, proof, confirm, done, challenge), a bad_line, closed(conn), cancel or the 300 s timer ends in FAILED with nothing written', () => {
  const frames = {
    'second allow': (w) => { w.allow(); return w.sh.frame(1, { t: 'allow', perm: 'view' }); },
    hello: (w) => w.sh.frame(1, w.phone.helloFrame()),
    reveal: (w) => w.sh.frame(1, { t: 'reveal', np: w.phone.np, mac: w.reveal.mac }),
    proof: (w) => w.sh.frame(1, { t: 'proof', mac: w.proof.mac }),
    confirm: (w) => w.sh.frame(1, { t: 'confirm', mac: Buffer.alloc(32) }),
    done: (w) => w.sh.frame(1, { t: 'done' }),
    challenge: (w) => w.sh.frame(1, { t: 'challenge', v: 1, nh: Buffer.alloc(16), name: 'x' }),
    'allow from another conn': (w) => w.sh.frame(2, { t: 'allow', perm: 'view' }),
    bad_line: (w) => w.sh.feed({ type: 'bad_line', conn: 1, reason: 'bad_json' }),
    'closed(conn)': (w) => w.sh.feed({ type: 'closed', conn: 1 }),
    cancel: (w) => w.sh.feed({ type: 'cancel' }),
    'timer human300': (w) => w.sh.feed({ type: 'timer', id: 'human300' }),
  };
  for (const [name, f] of Object.entries(frames)) {
    const w = wait(`human/end/${name}`);
    const eff = f(w);
    failedChecks(w, w.sh.allEffects(), name);
    void eff;
  }
});

test('S31q HelperPairing: a closed event of a socket the helper itself closed at the reveal (another conn) does not end the pairing', () => {
  const w = wait('human/stale-closed');
  w.sh.feed({ type: 'closed', conn: 77 });
  assert.equal(w.helper.state, 'WAIT_HUMAN');
  w.allow();
  assert.equal(w.helper.state, 'WAIT_HUMAN');
});

test('S31q HelperPairing: the 300 s timer runs from the proof and is not restarted by a wrong code, by Allow or by the right code', () => {
  const w = wait('human/human300');
  const startsOfHuman = () => w.sh.log.filter((x) => x.effect.type === 'timer_start' && x.effect.id === 'human300');
  assert.equal(startsOfHuman().length, 1);
  w.sh.advance(60000);
  w.type(w.phone.code === '111111' ? '222222' : '111111');
  w.allow();
  assert.equal(startsOfHuman().length, 1, 'no restart by a wrong code or by Allow');
  w.sh.advance(239999);
  assert.equal(w.helper.state, 'WAIT_HUMAN');
  w.sh.advance(1);
  failedChecks(w, w.sh.allEffects(), '300 s after the proof');
});

test('S46 PENDING: done -> PAIRED with ONE write_store of the record; the 20 s timer is cancelled; the key was in no effect before', () => {
  const w = wait('human/pending-done');
  w.allow();
  const confirmEff = w.type(w.phone.code);
  const keyBody = w.h.id.keyPem.replace(/-----[A-Z ]+-----|\s+/g, '').slice(0, 30);
  assert.ok(!JSON.stringify(w.sh.allEffects()).includes(keyBody), 'no private key in any effect before done');
  const eff = w.sh.frame(1, w.phone.onConfirm(sendTo(confirmEff, 1)[0]));
  assert.equal(w.helper.state, 'PAIRED');
  const writes = of(eff, 'write_store');
  assert.equal(writes.length, 1);
  assert.ok(eff.some((e) => e.type === 'timer_cancel' && e.id === 'pending20'));
  const r = writes[0].record;
  assert.equal(r.id, ref.longId(ref.fp(w.h.id.der)));
  assert.equal(r.fpH, ref.b64u(ref.fp(w.h.id.der)));
  assert.equal(r.fpP, ref.b64u(w.phone.fpP));
  assert.equal(r.certPem, w.h.id.pem);
  assert.equal(r.keyPem, w.h.id.keyPem);
  const body = r.phoneCertPem.replace(/-----(BEGIN|END) CERTIFICATE-----|\s+/g, '');
  assert.deepEqual(Buffer.from(body, 'base64'), w.phone.der, 'the phone certificate PEM is the DER the TLS socket showed');
  assert.match(r.phoneCertPem, /^-----BEGIN CERTIFICATE-----\r?\n/);
  assert.equal(r.phoneLabel, 'Test Phone');
  assert.equal(r.host, '10.0.0.5', 'the TCP peer address of the pairing connection');
  assert.equal(r.port, w.phone.port, 'the port from hello, not the TCP source port');
  assert.equal(r.createdAt, new Date(1_700_000_000_000).toISOString());
  assert.equal(r.lastUsedAt, null);
  assert.equal(r.state, 'active');
});

test('S46 PENDING: any other frame, a second done, bad_line, closed(conn), cancel or the 20 s timer ends in FAILED and nothing is ever written', () => {
  const events = {
    'second allow': (w) => w.sh.frame(1, { t: 'allow', perm: 'view' }),
    hello: (w) => w.sh.frame(1, w.phone.helloFrame()),
    confirm: (w) => w.sh.frame(1, { t: 'confirm', mac: Buffer.alloc(32) }),
    bad_line: (w) => w.sh.feed({ type: 'bad_line', conn: 1, reason: 'bad_json' }),
    'closed(conn)': (w) => w.sh.feed({ type: 'closed', conn: 1 }),
    cancel: (w) => w.sh.feed({ type: 'cancel' }),
    'pending20': (w) => w.sh.feed({ type: 'timer', id: 'pending20' }),
  };
  for (const [name, f] of Object.entries(events)) {
    const w = wait(`human/pending-end/${name}`);
    w.allow(); w.type(w.phone.code);
    assert.equal(w.helper.state, 'PENDING');
    f(w);
    assert.equal(w.helper.state, 'FAILED', name);
    assert.deepEqual(of(w.sh.allEffects(), 'write_store'), [], name);
    assert.ok(of(w.sh.allEffects(), 'drop_secrets').length >= 1, name);
    assert.deepEqual(finishes(w.sh.allEffects()), ['failed'], name);
    // a done that arrives after the failure writes nothing
    assert.deepEqual(of(w.sh.frame(1, { t: 'done' }), 'write_store'), [], `${name}: done after FAILED`);
  }
});

test('S46 PENDING: the 20 s timer fires exactly 20 s after the confirm and fails the pairing; done at 19.999 s still pairs', () => {
  const a = wait('human/pending20-late');
  a.allow(); const confirmEff = a.type(a.phone.code);
  a.sh.advance(20000);
  assert.equal(a.helper.state, 'FAILED');
  assert.deepEqual(of(a.sh.allEffects(), 'write_store'), []);
  const b = wait('human/pending20-ok');
  b.allow(); const c2 = b.type(b.phone.code);
  b.sh.advance(19999);
  assert.equal(b.helper.state, 'PENDING');
  b.sh.frame(1, b.phone.onConfirm(sendTo(c2, 1)[0]));
  assert.equal(b.helper.state, 'PAIRED');
  void confirmEff;
});

test('S46 PENDING: a done on a conn other than the verified one writes nothing', () => {
  const w = wait('human/done-other-conn');
  w.allow(); w.type(w.phone.code);
  const eff = w.sh.frame(2, { t: 'done' });
  assert.deepEqual(of(eff, 'write_store'), []);
  assert.deepEqual(of(w.sh.allEffects(), 'write_store'), []);
});

// ---------------------------------------------------------------- PAIRED, TESTED, UNTESTED (S40)
function paired(seed) {
  const w = wait(seed);
  w.allow();
  const confirmEff = w.type(w.phone.code);
  w.sh.frame(1, w.phone.onConfirm(sendTo(confirmEff, 1)[0]));
  return w;
}

test('S40 PAIRED: store_done ok -> close_listener, link_test(record), connect.testing_link; no connect.paired_* text before the link test ran', () => {
  const w = paired('human/paired-ok');
  const rec = of(w.sh.allEffects(), 'write_store')[0].record;
  const eff = w.sh.feed({ type: 'store_done', ok: true });
  assert.ok(of(eff, 'close_listener').length >= 1);
  assert.deepEqual(of(eff, 'link_test').map((e) => e.record), [rec]);
  assert.ok(printIds(eff).includes('connect.testing_link'));
  assert.equal(w.helper.state, 'PAIRED');
  assert.deepEqual(printIds(w.sh.allEffects()).filter((id) => id.startsWith('connect.paired_')), []);
  assert.deepEqual(finishes(w.sh.allEffects()), []);
});

test('S40 PAIRED: the phone closing its socket after done does not fail the pairing', () => {
  const w = paired('human/paired-closed');
  w.sh.feed({ type: 'closed', conn: 1 });
  assert.equal(w.helper.state, 'PAIRED');
  const eff = w.sh.feed({ type: 'store_done', ok: true });
  assert.ok(of(eff, 'link_test').length === 1);
});

test('S36 PAIRED: store_done not ok -> FAILED with connect.failed_store and finish(failed), and no link test', () => {
  const w = paired('human/paired-store-fail');
  const eff = w.sh.feed({ type: 'store_done', ok: false });
  assert.equal(w.helper.state, 'FAILED');
  assert.ok(printIds(eff).includes('connect.failed_store'));
  assert.deepEqual(finishes(eff), ['failed']);
  assert.deepEqual(of(eff, 'link_test'), []);
});

test('S40 PAIRED: link_test ok -> TESTED, "Paired with <name>. The link works." data, next step, finish(paired_tested)', () => {
  const w = paired('human/tested');
  w.sh.feed({ type: 'store_done', ok: true });
  const eff = w.sh.feed({ type: 'link_test', ok: true });
  assert.equal(w.helper.state, 'TESTED');
  const prints = of(eff, 'print');
  const tested = prints.find((p) => p.id === 'connect.paired_tested');
  assert.deepEqual(tested.params, { name: 'Test Phone' });
  assert.ok(prints.some((p) => p.id === 'connect.next_step'));
  assert.deepEqual(finishes(eff), ['paired_tested']);
  assert.ok(!prints.some((p) => p.id === 'connect.paired_untested'));
});

test('S40 PAIRED: link_test not ok -> UNTESTED, "Paired, not tested" with the causes, no "link works" text, finish(paired_untested); the pairing is kept', () => {
  const w = paired('human/untested');
  w.sh.feed({ type: 'store_done', ok: true });
  const eff = w.sh.feed({ type: 'link_test', ok: false, cause: 'timeout' });
  assert.equal(w.helper.state, 'UNTESTED');
  const ids = printIds(eff);
  assert.ok(ids.includes('connect.paired_untested'));
  assert.ok(ids.includes('connect.causes'));
  assert.ok(!ids.includes('connect.paired_tested'));
  assert.deepEqual(finishes(eff), ['paired_untested']);
  assert.deepEqual(of(w.sh.allEffects(), 'write_store').length, 1, 'still one write only; the shell rewrites the state through the store');
});

test('S40 TESTED UNTESTED FAILED: terminal states ignore every later event (no send, no write, no second finish)', () => {
  const t = paired('human/terminal-tested');
  t.sh.feed({ type: 'store_done', ok: true }); t.sh.feed({ type: 'link_test', ok: true });
  const f = wait('human/terminal-failed'); f.sh.feed({ type: 'cancel' });
  for (const w of [t, f]) {
    const before = w.helper.state;
    const events = [{ type: 'cancel' }, { type: 'code', text: '123456' }, { type: 'timer', id: 'human300' }, { type: 'timer', id: 'listen180' }, { type: 'closed', conn: 1 }, { type: 'link_test', ok: false }, { type: 'store_done', ok: false },
      { type: 'frame', conn: 1, frame: { t: 'done' } }, { type: 'frame', conn: 1, frame: { t: 'allow', perm: 'view' } }, { type: 'key_p' }];
    for (const e of events) {
      const eff = w.sh.feed(e);
      assert.deepEqual(of(eff, 'send'), [], `${before}: ${e.type}`);
      assert.deepEqual(of(eff, 'write_store'), []);
      assert.deepEqual(of(eff, 'finish'), [], `${before}: ${e.type} makes no second finish`);
      assert.equal(w.helper.state, before);
    }
  }
});

// ---------------------------------------------------------------- limits and the double
test('S31q HelperPairing: the constant of the odds is 3.01e-6 and bounds the three most likely codes under the mod bias (exact integer arithmetic)', () => {
  assert.equal(C.odds3Guesses, 3.01e-6);
  const space = 2n ** 48n;
  const maxPre = (space + 999999n) / 1000000n; // most likely code has this many preimages
  const exact = Number(3n * maxPre * 10n ** 15n / space) / 1e15;
  assert.ok(exact >= 3e-6 && exact <= C.odds3Guesses, `three most likely codes: ${exact}`);
  assert.ok(1 - Math.pow(1 - 1e-6, 3) < 3e-6, 'the formula 1-(1-1e-6)^3 counts repeats as separate guesses and is not an upper bound');
  assert.equal(C.maxWrongCodes, 3);
});

test('S46 limit of 1.3: a rogue helper that ignores codeP pairs with a phone whose owner taps Allow (the phone double cannot see the typed digits)', () => {
  const s = setup('ref', 'human/rogue');
  const r = reachWaitHuman(s.sh, s.phone, 1);
  s.sh.frame(1, s.phone.tapAllow());
  // the rogue helper (the reference machine with no code check) computes the confirm itself
  const confirm = { t: 'confirm', mac: ref.confirm(s.phone.k, s.phone.fpP, s.phone.fpHseen, s.phone.nh, s.phone.np) };
  assert.deepEqual(s.phone.onConfirm(confirm), { t: 'done' });
  assert.equal(s.phone.active, true);
  void r;
});

// ---------------------------------------------------------------- self-checks: the tests above have teeth
function countingScenario(kind) {
  const s = setup(kind, 'human/self-count');
  reachWaitHuman(s.sh, s.phone, 1);
  const wrong = s.phone.code === '111111' ? '222222' : '111111';
  for (let i = 0; i < 4; i++) s.sh.code(wrong);
  assert.equal(s.helper.snapshot().wrongCodes, 1, 'repeats of one wrong value count once');
  for (const bad of ['abc', '12345', '', '1234567']) s.sh.code(bad);
  assert.equal(s.helper.snapshot().wrongCodes, 1, 'malformed entries count nothing');
  assert.equal(s.helper.state, 'WAIT_HUMAN');
}
function orderScenario(kind) {
  const s = setup(kind, 'human/self-order');
  reachWaitHuman(s.sh, s.phone, 1);
  const a = s.sh.frame(1, s.phone.tapAllow());
  assert.deepEqual(of(a, 'send'), [], 'Allow alone sends no confirm');
  const wrong = s.phone.code === '111111' ? '222222' : '111111';
  s.sh.code(wrong);
  assert.deepEqual(of(s.sh.allEffects(), 'send').filter((e) => e.frame.t === 'confirm'), []);
  const t = setup(kind, 'human/self-order2');
  reachWaitHuman(t.sh, t.phone, 1);
  t.sh.frame(1, t.phone.tapAllow()); const c = t.sh.code(t.phone.code);
  const done = t.phone.onConfirm(sendTo(c, 1)[0]);
  assert.deepEqual(of(c, 'write_store'), [], 'nothing is written when the confirm is sent');
  assert.deepEqual(of(t.sh.allEffects(), 'write_store'), []);
  void done;
}
test('S31q S46 self-check: counting repeats or malformed entries, confirming on Allow alone, and writing before done are each caught; the reference machine passes', () => {
  for (const k of ['countRepeats', 'countMalformed']) assert.throws(() => countingScenario(k), undefined, k);
  for (const k of ['confirmOnAllowAlone', 'writeBeforeDone']) assert.throws(() => orderScenario(k), undefined, k);
  countingScenario('ref'); orderScenario('ref');
});
test('S31q S46 HelperPairing: the counting and order scenarios of the self-check pass on the real machine', () => { countingScenario(REAL); orderScenario(REAL); });
