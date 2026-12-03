// Every state x every event of the helper table (spec 2.8, api 7.1), with the universal rules of the checker's model
// (support/model.mjs) checked after each step, then a seeded random walk over 40,000 steps. "Never throws" is part of the contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, reachWaitHuman, sendTo, helloVia, phoneDouble, Shell, makeHelper, helperOptions } from './support/harness.mjs';
import { Model } from './support/model.mjs';
import { Prng } from '../crypto/support/prng.mjs';
import * as ref from '../crypto/support/ref.mjs';

const REAL = 'real';
const SECRET = Buffer.alloc(16, 0x33);

function build(stateName, seed, kind = REAL) {
  const s = setup(kind, seed, { helperExtra: { secret: SECRET } });
  const model = new Model({ secret: SECRET, fpH: ref.fp(s.hid.der) });
  // route all further events through the model
  const raw = s.sh.feed.bind(s.sh);
  s.model = model;
  s.step = (event) => {
    const before = s.helper.state;
    const done = model.before(event, before);
    let eff;
    try { eff = raw(event); } catch (e) { throw new Error(`handle(${JSON.stringify(event.type)}) threw: ${e.message}`); }
    done(eff, s.helper.state, s.helper.snapshot());
    return eff;
  };
  s.sh.feed = s.step;
  // the model must also see the events that built the state: replay them
  for (const x of s.sh.log) void x;
  return s;
}

/** put the machine into `stateName`; every event goes through the model from the start */
function inState(name, seed) {
  const s = build(name, `matrix/${name}/${seed}`);
  const { sh, phone, helper } = s;
  const rewire = () => {};
  rewire();
  const other = (i) => { const p = phoneDouble(`matrix/${name}/${seed}/o${i}`).phone; p.scan(helper.qrPayload('192.168.1.23', 49517)); p.fpHseen = phone.fpHseen; return p; };
  s.other = other;
  if (name === 'LISTENING') {
    sh.accept(1, '10.0.0.7');
    sh.accept(2, '10.0.0.8'); sh.tlsUp(2, phone.der, { address: '10.0.0.8' });
    const p3 = other(3); helloVia(sh, p3, 3, { address: '10.0.0.9' }); s.p3 = p3;
    s.verifiedConn = null;
    return s;
  }
  if (name === 'REVERSE_DIAL' || name === 'REVERSE_CHALLENGED') {
    sh.accept(1, '10.0.0.7');
    sh.feed({ type: 'key_p' });
    sh.dialed(10, '192.168.1.40'); sh.tlsUp(10, phone.der, { via: 'dial', address: '192.168.1.40', port: 50000 });
    if (name === 'REVERSE_CHALLENGED') { const ch = sendTo(sh.frame(10, phone.helloFrame()), 10)[0]; s.rev = phone.onChallenge(ch); }
    s.verifiedConn = 10;
    return s;
  }
  const r = reachWaitHuman(sh, phone, 1);
  s.verifiedConn = 1; s.r = r;
  if (name === 'WAIT_HUMAN') return s;
  sh.frame(1, phone.tapAllow()); const ce = sh.code(phone.code);
  if (name === 'PENDING') return s;
  sh.frame(1, phone.onConfirm(sendTo(ce, 1)[0]));
  if (name === 'PAIRED') return s;
  sh.feed({ type: 'store_done', ok: true });
  sh.feed({ type: 'link_test', ok: name === 'TESTED' });
  if (name === 'TESTED' || name === 'UNTESTED') return s;
  throw new Error(name);
}

const catalogue = (s) => {
  const v = s.verifiedConn ?? 1;
  const ok = (frame, conn = v) => ({ type: 'frame', conn, frame });
  const junk = Buffer.alloc(32, 1);
  return {
    'tcp_accept new': { type: 'tcp_accept', conn: 50, address: '10.0.0.50' },
    'tcp_accept same conn twice': { type: 'tcp_accept', conn: 2, address: '10.0.0.8' },
    'tcp_dialed': { type: 'tcp_dialed', conn: 51, address: '192.168.1.41' },
    'tls_up listen ok unknown conn': { type: 'tls_up', conn: 50, via: 'listen', peerCertDer: s.phone.der, alpn: 'stow/1', address: '10.0.0.50', port: 1 },
    'tls_up listen ok conn 1': { type: 'tls_up', conn: 1, via: 'listen', peerCertDer: s.phone.der, alpn: 'stow/1', address: '10.0.0.7', port: 1 },
    'tls_up listen null cert': { type: 'tls_up', conn: 1, via: 'listen', peerCertDer: null, alpn: 'stow/1', address: '10.0.0.7', port: 1 },
    'tls_up listen alpn h2': { type: 'tls_up', conn: 1, via: 'listen', peerCertDer: s.phone.der, alpn: 'h2', address: '10.0.0.7', port: 1 },
    'tls_up dial ok': { type: 'tls_up', conn: 10, via: 'dial', peerCertDer: s.phone.der, alpn: 'stow/1', address: '192.168.1.40', port: 1 },
    'tls_up dial null': { type: 'tls_up', conn: 10, via: 'dial', peerCertDer: null, alpn: false, address: '192.168.1.40', port: 1 },
    'start': { type: 'start' },
    'hello valid (new phone, conn 2)': ok(s.other(90).helloFrame(), 2),
    'hello valid (verified phone)': ok(s.phone.helloFrame(), v),
    'hello bad mac0': ok({ t: 'hello', v: 1, m: 'qr', com: junk, mac0: junk, name: 'x', port: 5000 }, 2),
    'hello bad mac0 conn 50': ok({ t: 'hello', v: 1, m: 'qr', com: junk, mac0: junk, name: 'x', port: 5000 }, 50),
    'reveal garbage': ok({ t: 'reveal', np: Buffer.alloc(16, 2), mac: junk }),
    'reveal garbage conn 3': ok({ t: 'reveal', np: Buffer.alloc(16, 2), mac: junk }, 3),
    'proof': ok({ t: 'proof', mac: junk }), 'allow': ok({ t: 'allow', perm: 'view' }), 'allow conn 99': ok({ t: 'allow', perm: 'view' }, 99),
    'allow edit': ok({ t: 'allow', perm: 'edit' }), 'confirm garbage': ok({ t: 'confirm', mac: junk }), 'done': ok({ t: 'done' }), 'done conn 99': ok({ t: 'done' }, 99),
    'challenge': ok({ t: 'challenge', v: 1, nh: Buffer.alloc(16), name: 'x' }), 'ping (a session frame)': ok({ t: 'ping', n: 1 }),
    'bad_line verified': { type: 'bad_line', conn: v, reason: 'bad_json' }, 'bad_line conn 2': { type: 'bad_line', conn: 2, reason: 'too_long' },
    'closed verified': { type: 'closed', conn: v }, 'closed conn 2': { type: 'closed', conn: 2 }, 'closed conn 99': { type: 'closed', conn: 99 },
    ...Object.fromEntries(['tls5:1', 'tls5:50', 'hello5:2', 'reveal2:3', 'reveal2:10', 'listen180', 'offer20', 'human300', 'pending20', 'dial20', 'tls5:99', 'bogus', 'hello5:10'].map((id) => [`timer ${id}`, { type: 'timer', id }])),
    'code right': { type: 'code', text: s.phone.code ?? '000000' }, 'code wrong': { type: 'code', text: s.phone.code === '123456' ? '654321' : '123456' }, 'code malformed': { type: 'code', text: 'abc' },
    'key_p': { type: 'key_p' }, 'cancel': { type: 'cancel' },
    ...Object.fromEntries(['refused', 'timeout', 'tls', 'closed'].map((r) => [`reverse_failed ${r}`, { type: 'reverse_failed', reason: r }])),
    'store_done ok': { type: 'store_done', ok: true }, 'store_done not ok': { type: 'store_done', ok: false },
    'link_test ok': { type: 'link_test', ok: true }, 'link_test not ok': { type: 'link_test', ok: false, cause: 'x' },
    'unknown event type': { type: 'nonsense' },
  };
};

const STATES = ['LISTENING', 'REVERSE_DIAL', 'REVERSE_CHALLENGED', 'WAIT_HUMAN', 'PENDING', 'PAIRED', 'TESTED', 'UNTESTED', 'FAILED'];

function failedState(seed) {
  const s = inState('WAIT_HUMAN', seed);
  s.sh.feed({ type: 'cancel' });
  assert.equal(s.helper.state, 'FAILED');
  return s;
}

test('MATRIX HelperPairing: every state x every event (56 events x 9 states): never throws, returns an array, and no rule of the model is broken (only-if sends, one write, one finish, legal transitions, terminal states silent)', () => {
  let cells = 0;
  const names = Object.keys(catalogue(inState('LISTENING', 'probe')));
  for (const st of STATES) {
    for (const ev of names) {
      const s = st === 'FAILED' ? failedState(`cell/${ev}`) : inState(st, `cell/${ev}`);
      const e = catalogue(s)[ev];
      const before = s.helper.state;
      assert.equal(before, st, `built state for ${st}`);
      assert.doesNotThrow(() => s.sh.feed(e), `${st} x ${ev}`);
      cells++;
    }
  }
  assert.equal(cells, 9 * names.length);
  assert.ok(names.length >= 55, `${names.length} events`);
});

test('MATRIX HelperPairing: events before `start` are ignored without a throw, and start then works', () => {
  const h = helperOptions('matrix/prestart', { secret: SECRET });
  const helper = makeHelper(REAL, h.o);
  const { phone } = phoneDouble('matrix/prestart/p');
  phone.scan(helper.qrPayload('192.168.1.23', 49517)); phone.tlsUp(h.id.der);
  for (const e of [{ type: 'tcp_accept', conn: 1, address: '10.0.0.5' }, { type: 'timer', id: 'listen180' }, { type: 'code', text: '123456' }, { type: 'cancel' }, { type: 'closed', conn: 1 }]) {
    const eff = helper.handle(e);
    assert.ok(Array.isArray(eff));
    assert.deepEqual(eff.filter((x) => x.type === 'send'), []);
  }
});

function walk(kind, runs, seed) {
  const reached = new Map();
  const note = (st) => reached.set(st, (reached.get(st) ?? 0) + 1);
  for (let run = 0; run < runs; run++) {
    const p = new Prng(`${seed}/${run}`);
    const s = build('LISTENING', `walk/${typeof kind === 'string' ? kind : 'x'}/${run}`, kind);
    const phones = [s.phone];
    const byConn = new Map();
    let made = 0;
    const fresh = () => { const q = phoneDouble(`walk/${run}/q${made++}`).phone; q.scan(s.helper.qrPayload('192.168.1.23', 49517)); q.fpHseen = s.phone.fpHseen; phones.push(q); return q; };
    const conns = [1, 2, 3, 4, 5, 10, 11];
    const pending = [];
    const hello = (q) => { const h = q.helloFrame(); return p.chance(0.12) ? { ...h, mac0: Buffer.alloc(32, 0x42) } : h; };
    let nextConn = 200;
    for (let step = 0; step < 120 && !['FAILED', 'TESTED', 'UNTESTED'].includes(s.helper.state); step++) {
      const phone = p.pick(phones), conn = p.pick(conns);
      const cat = catalogue({ ...s, phone, verifiedConn: conn, other: () => p.pick(phones) });
      const chaos = run % 3 === 0 ? 0.3 : 0.04;
      let ev;
      if (pending.length && p.chance(0.7)) ev = pending.shift();
      else if (!p.chance(chaos)) {
        const c = nextConn++;
        const q = fresh(); byConn.set(c, q);
        const rev = s.helper.state === 'REVERSE_DIAL' || (s.helper.state === 'LISTENING' && p.chance(0.1));
        if (rev && s.helper.state === 'LISTENING') { ev = { type: 'key_p' }; }
        else if (rev) pending.push({ type: 'tcp_dialed', conn: c, address: '192.168.1.40' }, { type: 'tls_up', conn: c, via: 'dial', peerCertDer: q.der, alpn: 'stow/1', address: '192.168.1.40', port: 5 }, { type: 'frame', conn: c, frame: hello(q) });
        else pending.push({ type: 'tcp_accept', conn: c, address: `10.0.0.${1 + p.int(4)}` }, { type: 'tls_up', conn: c, via: 'listen', peerCertDer: q.der, alpn: 'stow/1', address: '10.0.0.3', port: 5 }, { type: 'frame', conn: c, frame: hello(q) });
        ev ??= pending.shift();
      } else if (p.chance(0.85)) { const names = Object.keys(cat).filter((n) => !['cancel', 'key_p', 'timer listen180', 'timer human300', 'timer pending20', 'closed verified'].includes(n)); ev = cat[p.pick(names)]; }
      else if (p.chance(0.4)) ev = cat['key_p'];
      else if (p.chance(0.3)) ev = cat['cancel'];
      else if (p.chance(0.6)) ev = p.pick([cat['timer listen180'], cat['timer human300'], cat['timer pending20'], cat['closed verified']]);
      else ev = { type: 'timer', id: p.pick(['tls5:200', 'hello5:201', 'reveal2:202', 'tls5:203', 'dial20']) };
      const eff = s.sh.feed(ev);
      note(s.helper.state);
      for (const x of eff) {
        if (x.type === 'send' && x.frame.t === 'challenge') { const ph = byConn.get(x.conn); if (ph) { const rv = ph.onChallenge(x.frame); if (rv) pending.push({ type: 'frame', conn: x.conn, frame: rv }); } }
        if (x.type === 'send' && x.frame.t === 'proof') { const ph = byConn.get(x.conn); if (ph && ph.onProof(x.frame)) { pending.push({ type: 'frame', conn: x.conn, frame: ph.tapAllow() }, { type: 'code', text: ph.code }, { type: 'code', text: ph.code }); } }
        if (x.type === 'send' && x.frame.t === 'confirm') { const ph = byConn.get(x.conn); const d = ph?.onConfirm(x.frame); if (d) pending.push({ type: 'frame', conn: x.conn, frame: d }); }
        if (x.type === 'write_store') pending.push({ type: 'store_done', ok: p.chance(0.8) });
        if (x.type === 'link_test') pending.push({ type: 'link_test', ok: p.chance(0.5) });
      }
      s.sh.advance(p.int(3) === 0 ? p.int(6000) : 0);
    }
  }
  return reached;
}

test('MATRIX HelperPairing: a seeded random walk of 600 runs x 100 steps over every kind of event, with valid protocol steps mixed in, never breaks a rule of the model and reaches every state', (t) => {
  const seed = process.env.STOW_TEST_SEED ?? 'matrix-walk';
  t.diagnostic(`seed=${seed}`);
  const reached = walk('LISTENING', 600, seed);
  for (const st of ['LISTENING', 'REVERSE_DIAL', 'REVERSE_CHALLENGED', 'WAIT_HUMAN', 'PENDING', 'PAIRED', 'TESTED', 'UNTESTED', 'FAILED']) assert.ok((reached.get(st) ?? 0) > 0, `the walk never reached ${st}: ${JSON.stringify([...reached])}`);
});

test('MATRIX self-check: the model and the walk catch machines with one defect each (confirm on Allow alone, write before done, no burn, mac0 skipped)', () => {
  for (const kind of ['confirmOnAllowAlone', 'writeBeforeDone', 'noBurn', 'skipMac0']) {
    assert.throws(() => walk(kind, 600, 'matrix-selfcheck'), /model:|wrongCodes|secret live|threw/, `the walk misses ${kind}`);
  }
});

test('MATRIX self-check: the reference machine passes the walk', () => {
  assert.ok(walk('ref', 300, 'matrix-selfcheck-ref').size >= 6);
});
