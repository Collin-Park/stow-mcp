// S29 and S143: the PEER pool (8 sockets, 2 per source), the eviction rule, slot release by timers and closed(conn),
// the CHALLENGED cap (4), and the squatter scenarios. Each scenario is a function of the machine kind, so the same
// scenario runs on the real class (must pass) and on reference machines with ONE defect each (must be caught).
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, phoneDouble, helloVia, sendTo, closes, of, Shell, helperOptions, makeHelper } from './support/harness.mjs';
import { Prng } from '../crypto/support/prng.mjs';
import { refIdentity } from '../crypto/support/der.mjs';

const REAL = 'real';
const noSend = (eff) => assert.deepEqual(of(eff, 'send'), []);
const conns = (h) => h.snapshot().conns.map((c) => c.conn).sort((a, b) => a - b);
const peers = (h) => h.snapshot().conns.filter((c) => c.sub === 'PEER').map((c) => c.conn).sort((a, b) => a - b);

// ------------------------------------------------------------------ scenarios
function perSourceEviction(kind) {
  const { sh, helper } = setup(kind, 'pool/per-source');
  sh.accept(1, '10.0.0.1'); sh.accept(2, '10.0.0.1');
  const eff = sh.accept(3, '10.0.0.1');
  assert.deepEqual(closes(eff), [1], 'the third socket of a source closes that source\'s OLDEST socket');
  assert.ok(eff.some((e) => e.type === 'timer_start' && e.id === 'tls5:3' && e.ms === 5000));
  assert.deepEqual(peers(helper), [2, 3]);
  const other = sh.accept(4, '10.0.0.2');
  assert.deepEqual(closes(other), [], 'another source is not touched');
}

function poolFullEvictsSourceWithMost(kind) {
  // order of arrival: S1 (single, the very oldest), A, A, then five singles; the pool is full with 8
  const { sh, helper } = setup(kind, 'pool/full');
  const arrivals = [[1, 'S1'], [2, 'A'], [3, 'A'], [4, 'S2'], [5, 'S3'], [6, 'S4'], [7, 'S5'], [8, 'S6']];
  for (const [c, a] of arrivals) assert.deepEqual(closes(sh.accept(c, a)), [], `no eviction while the pool has room (conn ${c})`);
  assert.equal(peers(helper).length, 8);
  const eff = sh.accept(9, 'NEW');
  assert.deepEqual(closes(eff), [2], 'the pool is full: the oldest socket of the source that holds the most (A holds 2), not the globally oldest socket (conn 1)');
  assert.deepEqual(peers(helper), [1, 3, 4, 5, 6, 7, 8, 9]);
}

function poolFullTieBreak(kind) {
  // A, B, C hold 2 each (pool 6) + two singles; A's oldest is the OLDEST of the three
  const a = setup(kind, 'pool/tie-a');
  for (const [c, s] of [[1, 'A'], [2, 'B'], [3, 'C'], [4, 'A'], [5, 'B'], [6, 'C'], [7, 'D'], [8, 'E']]) a.sh.accept(c, s);
  assert.deepEqual(closes(a.sh.accept(9, 'F')), [1], 'tie between A, B, C: the source whose oldest socket is oldest (A, conn 1)');
  const b = setup(kind, 'pool/tie-c');
  for (const [c, s] of [[1, 'C'], [2, 'A'], [3, 'B'], [4, 'A'], [5, 'B'], [6, 'C'], [7, 'D'], [8, 'E']]) b.sh.accept(c, s);
  assert.deepEqual(closes(b.sh.accept(9, 'F')), [1], 'tie: C holds the oldest socket (conn 1)');
  const c = setup(kind, 'pool/tie-b');
  for (const [cn, s] of [[1, 'D'], [2, 'B'], [3, 'A'], [4, 'B'], [5, 'A'], [6, 'E'], [7, 'C'], [8, 'C']]) c.sh.accept(cn, s);
  assert.deepEqual(closes(c.sh.accept(9, 'F')), [2], 'A, B, C hold 2: B holds the oldest of those (conn 2); the older single conn 1 is not chosen');
}

function sourceAtTwoWithFullPool(kind) {
  const { sh, helper } = setup(kind, 'pool/two-full');
  for (const [c, s] of [[1, 'X'], [2, 'A'], [3, 'A'], [4, 'B'], [5, 'B'], [6, 'C'], [7, 'C'], [8, 'D']]) sh.accept(c, s);
  const eff = sh.accept(9, 'B');
  assert.deepEqual(closes(eff), [4], 'a source that already holds 2 loses ITS oldest socket, not the globally oldest (conn 1) and not A\'s');
  assert.deepEqual(peers(helper), [1, 2, 3, 5, 6, 7, 8, 9]);
}

function slotReleaseByTimerAndClose(kind) {
  const a = setup(kind, 'pool/release-timer');
  a.sh.accept(1, 'A'); a.sh.accept(2, 'A');
  assert.deepEqual(closes(a.sh.feed({ type: 'timer', id: 'tls5:1' })), [1]);
  assert.deepEqual(peers(a.helper), [2], 'the timer releases the slot (no wait for a TLS result)');
  assert.deepEqual(closes(a.sh.accept(3, 'A')), [], 'a new socket of the same source is admitted without evicting conn 2');
  assert.deepEqual(peers(a.helper), [2, 3]);
  const b = setup(kind, 'pool/release-closed');
  b.sh.accept(1, 'A'); b.sh.accept(2, 'A');
  b.sh.feed({ type: 'closed', conn: 2 });
  assert.deepEqual(peers(b.helper), [1]);
  assert.deepEqual(closes(b.sh.accept(3, 'A')), []);
  const c = setup(kind, 'pool/release-hello5');
  c.sh.accept(1, 'A'); c.sh.tlsUp(1, c.phone.der, { address: 'A' }); c.sh.accept(2, 'A');
  assert.deepEqual(closes(c.sh.feed({ type: 'timer', id: 'hello5:1' })), [1]);
  assert.deepEqual(closes(c.sh.accept(3, 'A')), []);
  // the pool never stays full after a burst of timers
  const d = setup(kind, 'pool/release-burst');
  for (let i = 1; i <= 8; i++) d.sh.accept(i, `S${i}`);
  for (let i = 1; i <= 8; i++) d.sh.feed({ type: 'timer', id: `tls5:${i}` });
  assert.deepEqual(peers(d.helper), []);
  for (let i = 11; i <= 18; i++) assert.deepEqual(closes(d.sh.accept(i, `T${i}`)), [], 'a free pool admits 8 new sockets with no eviction');
}

function challengedCap(kind) {
  const s = setup(kind, 'pool/challenged');
  const phones = [1, 2, 3, 4, 5].map((i) => {
    const p = phoneDouble(`pool/challenged/p${i}`).phone;
    p.scan(s.helper.qrPayload('192.168.1.23', 49517)); p.fpHseen = s.phone.fpHseen;
    return p;
  });
  for (let i = 0; i < 4; i++) assert.ok(helloVia(s.sh, phones[i], i + 1, { address: `10.0.1.${i}` }), `challenge ${i + 1}`);
  const eff = (() => { s.sh.accept(5, '10.0.1.9'); s.sh.tlsUp(5, phones[4].der, { address: '10.0.1.9' }); return s.sh.frame(5, phones[4].helloFrame()); })();
  noSend(eff);
  assert.ok(closes(eff).includes(5), 'a fifth verified hello is closed and gets nothing');
  assert.equal(s.helper.snapshot().conns.filter((c) => c.sub === 'CHALLENGED').length, 4);
  // challenged sockets do not use the PEER pool: eight more PEERs fit with no eviction of a challenged socket
  for (let i = 20; i < 28; i++) assert.deepEqual(closes(s.sh.accept(i, `Z${i}`)), []);
  assert.equal(s.helper.snapshot().conns.filter((c) => c.sub === 'CHALLENGED').length, 4);
  // reveal2 frees a CHALLENGED slot
  s.sh.feed({ type: 'timer', id: 'reveal2:1' });
  s.sh.accept(30, '10.0.1.9'); s.sh.tlsUp(30, phones[4].der, { address: '10.0.1.9' });
  assert.ok(sendTo(s.sh.frame(30, phones[4].helloFrame()), 30)[0], 'after reveal2 the slot is free again');
}

// ------------------------------------------------------------------ squatters
class Sim {
  constructor() { this.t = 0; this.q = []; this.n = 0; }
  at(t, fn) { this.q.push({ t, n: this.n++, fn }); }
  run(sh, until) {
    for (;;) {
      this.q.sort((a, b) => a.t - b.t || a.n - b.n);
      const next = this.q[0];
      if (!next || next.t > until) break;
      this.q.shift();
      if (next.t > sh.now) sh.advance(next.t - sh.now);
      this.t = next.t;
      next.fn();
    }
    if (until > sh.now) sh.advance(until - sh.now);
  }
}

/** S143 (a): squatters WITH a valid certificate and no QR send hello with a wrong mac0 and reopen after `lagMs`. */
function squatterBadMac0(kind, seed, lagMs) {
  const s = setup(kind, `squat/${kind}/${lagMs}/${seed}`, { autoClosed: true });
  const p = new Prng(`squat/${lagMs}/${seed}`);
  const sq = refIdentity((n) => p.bytes(n));
  const sim = new Sim();
  let next = 100;
  const addrs = ['10.9.0.1', '10.9.0.2'];
  const open = (addr, slot) => {
    const c = next++;
    s.sh.accept(c, addr);
    s.sh.tlsUp(c, sq.der, { address: addr, port: 1000 + slot });
    const eff = s.sh.frame(c, { t: 'hello', v: 1, m: 'qr', com: p.bytes(32), mac0: p.bytes(32), name: 'squat', port: 5000 });
    const reopen = () => sim.at(s.sh.now + lagMs, () => open(addr, slot));
    if (closes(eff).includes(c) || s.helper.snapshot().conns.every((x) => x.conn !== c)) reopen();
    else sim.at(s.sh.now + 2000, () => { reopen(); }); // a challenged squatter is closed by reveal2; then it reopens
  };
  for (const a of addrs) for (let slot = 0; slot < 2; slot++) sim.at(0, () => open(a, slot));
  let challenge = null;
  const good = s.phone;
  const tau = 100 + p.int(8000);
  sim.at(tau, () => { challenge = helloVia(s.sh, good, 5000, { address: '10.0.0.5' }); });
  sim.run(s.sh, tau + 10);
  assert.ok(challenge, `the good phone got its challenge at t=${tau} ms with lag ${lagMs} ms`);
  const eff = s.sh.frame(5000, good.onChallenge(challenge));
  assert.equal(sendTo(eff, 5000)[0]?.t, 'proof', 'and reaches WAIT_HUMAN');
}

/** S143 (b): 4 sources keep 2 silent sockets each and open a new one every 0.5 ms (2000 per second per source). */
function squatterFlood(kind, seed) {
  const s = setup(kind, `flood/${kind}/${seed}`, { autoClosed: true });
  const p = new Prng(`flood/${seed}`);
  const sim = new Sim();
  let next = 1000;
  const sources = ['10.8.0.1', '10.8.0.2', '10.8.0.3', '10.8.0.4'];
  const tick = (a, t) => { s.sh.accept(next++, a); if (t < 400) sim.at(t + 0.5, () => tick(a, t + 0.5)); };
  for (const a of sources) { sim.at(0, () => tick(a, 0)); sim.at(0.1, () => { s.sh.accept(next++, a); }); }
  const tau = 50 + p.int(100);
  let challenge = null, tlsOk = false;
  sim.at(tau, () => { s.sh.accept(9000, '10.0.0.5'); });
  sim.at(tau + 15, () => { s.sh.tlsUp(9000, s.phone.der, { address: '10.0.0.5', port: 40000 }); tlsOk = s.helper.snapshot().conns.some((c) => c.conn === 9000); });
  sim.at(tau + 20, () => { challenge = sendTo(s.sh.frame(9000, s.phone.helloFrame()), 9000)[0] ?? null; });
  sim.run(s.sh, tau + 30);
  assert.ok(tlsOk, 'the good phone still holds its PEER slot 15 ms after it connected, under 8000 new sockets per second');
  assert.ok(challenge, 'and gets its challenge (a CHALLENGED slot)');
  const eff = s.sh.frame(9000, s.phone.onChallenge(challenge));
  assert.equal(sendTo(eff, 9000)[0]?.t, 'proof');
}

// ------------------------------------------------------------------ tests
test('S29 HelperPairing: a third socket of one source closes that source\'s oldest PEER; other sources are not touched', () => perSourceEviction(REAL));
test('S29 HelperPairing: with the pool full (8) the oldest PEER of the source that holds the most is closed, not the globally oldest socket', () => poolFullEvictsSourceWithMost(REAL));
test('S29 HelperPairing: ties between sources that hold the most are broken by the source whose oldest socket is oldest', () => poolFullTieBreak(REAL));
test('S29 HelperPairing: a source that already holds 2 loses its own oldest socket even when the pool is full', () => sourceAtTwoWithFullPool(REAL));
test('S29 HelperPairing: a slot is released by the tls5 / hello5 timer events and by closed(conn), never by waiting for a TLS result', () => slotReleaseByTimerAndClose(REAL));
test('S29 HelperPairing: at most 4 CHALLENGED sockets; a fifth verified hello is closed with nothing sent; CHALLENGED does not use PEER slots; reveal2 frees a slot', () => challengedCap(REAL));

test('S29 self-check: plain oldest-socket eviction fails the pool scenarios', () => {
  assert.throws(() => poolFullEvictsSourceWithMost('plainEviction'));
  assert.throws(() => perSourceEviction('plainEviction'));
});
test('S29 self-check: releasing a slot only on a TLS result (never on a timer or closed) fails the release scenario (M37)', () => {
  assert.throws(() => slotReleaseByTimerAndClose('releaseOnTlsResult'));
});
test('M37 HelperPairing: after a tls5 timer or a closed(conn) the pool count drops AT ONCE (read from the snapshot, no TLS result needed), so a full pool of 8 admits 8 new sockets with no eviction', () => {
  const a = setup(REAL, 'pool/m37-timer');
  for (let i = 1; i <= 8; i++) a.sh.accept(i, `S${i}`);
  assert.equal(peers(a.helper).length, 8);
  for (let i = 1; i <= 8; i++) {
    a.sh.feed({ type: 'timer', id: `tls5:${i}` });
    assert.equal(peers(a.helper).length, 8 - i, `after the tls5 timer of conn ${i}`);
  }
  const b = setup(REAL, 'pool/m37-closed');
  for (let i = 1; i <= 8; i++) b.sh.accept(i, `S${i}`);
  for (let i = 1; i <= 8; i++) {
    b.sh.feed({ type: 'closed', conn: i });
    assert.equal(peers(b.helper).length, 8 - i, `after closed(${i})`);
  }
  for (let i = 11; i <= 18; i++) assert.deepEqual(closes(b.sh.accept(i, `T${i}`)), [], 'no eviction while the pool has room');
});
test('S29 self-check: the defect "release on the TLS result only" fails the M37 count test with an AssertionError (a failed check, not a hang)', () => {
  const t0 = Date.now();
  assert.throws(() => {
    const a = setup('releaseOnTlsResult', 'pool/m37-timer');
    for (let i = 1; i <= 8; i++) a.sh.accept(i, `S${i}`);
    a.sh.feed({ type: 'timer', id: 'tls5:1' });
    assert.equal(peers(a.helper).length, 7);
  }, { name: 'AssertionError' });
  assert.ok(Date.now() - t0 < 5000, 'the check ends at once');
});

test('S29 self-check: the reference machine itself passes every pool scenario', () => {
  for (const f of [perSourceEviction, poolFullEvictsSourceWithMost, poolFullTieBreak, sourceAtTwoWithFullPool, slotReleaseByTimerAndClose, challengedCap]) f('ref');
});

test('S143 HelperPairing: squatters with a valid certificate and a wrong mac0 (2 addresses x 2 sockets, reopening after 1 ms, 50 ms, 500 ms) never keep a good phone out of its window (300 seeded runs per lag)', (t) => {
  t.diagnostic('seeds 0..299 per lag');
  for (const lag of [1, 50, 500]) for (let seed = 0; seed < 300; seed++) squatterBadMac0(REAL, seed, lag);
});

test('S143 HelperPairing: 4 sources x 2 sockets opening new sockets at 2000 per second each leave the good phone a PEER slot and a CHALLENGED slot every time (200 seeded runs)', () => {
  for (let seed = 0; seed < 200; seed++) squatterFlood(REAL, seed);
});

test('S143 self-check: a machine that skips the mac0 check is caught by the squatter scenario (the good phone got a slot in a tiny share of tries)', () => {
  let failed = 0;
  for (const lag of [1, 50, 500]) for (let seed = 0; seed < 40; seed++) { try { squatterBadMac0('skipMac0', seed, lag); } catch { failed++; } }
  assert.ok(failed >= 100, `only ${failed} of 120 runs caught the missing mac0 check`);
});

test('S143 self-check: plain oldest-socket eviction is caught by the flood scenario', () => {
  let failed = 0;
  for (let seed = 0; seed < 40; seed++) { try { squatterFlood('plainEviction', seed); } catch { failed++; } }
  assert.ok(failed >= 30, `only ${failed} of 40 runs caught plain eviction`);
});

test('S143 self-check: the reference machine passes both squatter scenarios', () => {
  for (const lag of [1, 50, 500]) for (let seed = 0; seed < 30; seed++) squatterBadMac0('ref', seed, lag);
  for (let seed = 0; seed < 30; seed++) squatterFlood('ref', seed);
});

test('S143 HelperPairing: a squatter that HOLDS the QR (a photographer) can delay a pairing; the test records this as the accepted case (2.6): with 4 CHALLENGED squatters a good phone is refused until reveal2 frees a slot', () => {
  const s = setup(REAL, 'squat/photographer');
  const squatters = [1, 2, 3, 4].map((i) => {
    const p = phoneDouble(`squat/photographer/${i}`).phone;
    p.scan(s.helper.qrPayload('192.168.1.23', 49517)); p.fpHseen = s.phone.fpHseen; return p;
  });
  for (const [i, p] of squatters.entries()) assert.ok(helloVia(s.sh, p, i + 1, { address: `10.0.2.${i}` }));
  s.sh.accept(9, '10.0.0.5'); s.sh.tlsUp(9, s.phone.der, { address: '10.0.0.5' });
  noSend(s.sh.frame(9, s.phone.helloFrame()));
  s.sh.advance(2000);
  s.sh.accept(10, '10.0.0.5'); s.sh.tlsUp(10, s.phone.der, { address: '10.0.0.5' });
  assert.ok(sendTo(s.sh.frame(10, s.phone.helloFrame()), 10)[0], 'a free slot after the 2 s reveal timers');
});
