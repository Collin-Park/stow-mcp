// Test harness for the pairing machine: a virtual timer shell, builders, and a factory that makes the REAL machine or the
// reference machine (with a named defect) behind one interface.
import { HelperPairing } from '../../../src/pairing.mjs';
import { ReferenceHelper } from './ref_helper.mjs';
import { ScriptedPhone } from './phone.mjs';
import { refIdentity } from '../../crypto/support/der.mjs';
import { Prng } from '../../crypto/support/prng.mjs';
import * as ref from '../../crypto/support/ref.mjs';

export const ALPN = 'stow/1';

/** kind: 'real' | 'ref' | a mutant name of ReferenceHelper | { mutants, profile } */
export function makeHelper(kind, o) {
  // STOW_HELPER_UNDER_TEST=ref runs the tests against the checker's own reference machine (a trial of the tests, not of src/)
  // STOW_HELPER_MUTANT=<name> (with STOW_HELPER_UNDER_TEST=ref) puts ONE defect of ReferenceHelper behind the name 'real': mutant_table.test.mjs runs the
  // killing test file against it and requires a failure (a mutation test of the checkers themselves)
  if (kind === 'real') {
    if (process.env.STOW_HELPER_UNDER_TEST !== 'ref') return new HelperPairing(o);
    const m = process.env.STOW_HELPER_MUTANT;
    return new ReferenceHelper(m ? { ...o, mutants: { [m]: true } } : o);
  }
  if (kind === 'ref') return new ReferenceHelper(o);
  if (typeof kind === 'string') return new ReferenceHelper({ ...o, mutants: { [kind]: true } });
  return new ReferenceHelper({ ...o, ...kind });
}

/** A fresh helper identity (valid reference certificate) and everything needed to build a machine. */
export function helperOptions(seed, extra = {}) {
  const p = new Prng(seed);
  const id = refIdentity((n) => p.bytes(n));
  const log = [];
  const randomBytes = (n) => { const b = p.bytes(n); log.push({ n, b: Buffer.from(b) }); return b; };
  return {
    p, log,
    o: { randomBytes, identity: { certDer: id.der, certPem: id.pem, keyPem: id.keyPem }, hostLabel: 'Test-Mac', now: () => 1_700_000_000_000, ...extra },
    id,
  };
}

export function phoneDouble(seed, extra = {}) {
  const p = new Prng(seed);
  const id = refIdentity((n) => p.bytes(n));
  return { phone: new ScriptedPhone({ der: id.der, random: (n) => p.bytes(n), ...extra }), id };
}

/** Drives a machine like the real shell would: virtual timers, optional automatic `closed` events after `close` effects. */
export class Shell {
  constructor(helper, { autoClosed = false } = {}) {
    this.h = helper; this.autoClosed = autoClosed;
    this.now = 0; this.timers = new Map(); this.log = []; this.closed = new Set(); this.errors = [];
  }
  feed(event) {
    let eff;
    try { eff = this.h.handle(event); } catch (e) { this.errors.push(e); throw e; }
    if (!Array.isArray(eff)) throw new Error(`handle(${event.type}) did not return an array`);
    for (const e of eff) {
      this.log.push({ at: this.now, event, effect: e });
      if (e.type === 'timer_start') this.timers.set(e.id, { due: this.now + e.ms, ms: e.ms });
      else if (e.type === 'timer_cancel') this.timers.delete(e.id);
    }
    if (this.autoClosed) {
      for (const e of eff) if (e.type === 'close' && !this.closed.has(e.conn)) { this.closed.add(e.conn); this.feed({ type: 'closed', conn: e.conn }); }
    }
    return eff;
  }
  /** fire every due timer in time order up to now + ms (a timer started inside runs too when due) */
  advance(ms) {
    const end = this.now + ms;
    for (;;) {
      let next = null;
      for (const [id, t] of this.timers) if (t.due <= end && (next === null || t.due < next.due)) next = { id, due: t.due };
      if (!next) break;
      this.now = next.due; this.timers.delete(next.id);
      this.feed({ type: 'timer', id: next.id });
    }
    this.now = end;
  }
  start() { return this.feed({ type: 'start' }); }
  accept(conn, address) { return this.feed({ type: 'tcp_accept', conn, address }); }
  dialed(conn, address) { return this.feed({ type: 'tcp_dialed', conn, address }); }
  tlsUp(conn, der, { via = 'listen', alpn = ALPN, address = '10.0.0.5', port = 40000 } = {}) { return this.feed({ type: 'tls_up', conn, via, peerCertDer: der, alpn, address, port }); }
  frame(conn, frame) { return this.feed({ type: 'frame', conn, frame }); }
  code(text) { return this.feed({ type: 'code', text }); }
  timerOpen(id) { return this.timers.has(id); }
  allEffects() { return this.log.map((x) => x.effect); }
  effects(type) { return this.allEffects().filter((e) => e.type === type); }
  sends(conn) { return this.effects('send').filter((e) => conn === undefined || e.conn === conn).map((e) => e.frame); }
}

export const of = (eff, type) => eff.filter((e) => e.type === type);
export const printIds = (eff) => eff.filter((e) => e.type === 'print').map((e) => e.id);
export const sendTo = (eff, conn) => eff.filter((e) => e.type === 'send' && e.conn === conn).map((e) => e.frame);
export const closes = (eff) => eff.filter((e) => e.type === 'close').map((e) => e.conn);

/** Make a helper behind a Shell and scan its QR with a phone double. */
export function setup(kind, seed, { helperExtra = {}, phoneExtra = {}, autoClosed = false, address = '192.168.1.23', port = 49517 } = {}) {
  const h = helperOptions(`${seed}/helper`, helperExtra);
  const helper = makeHelper(kind, h.o);
  const sh = new Shell(helper, { autoClosed });
  sh.start();
  const { phone, id: phoneId } = phoneDouble(`${seed}/phone`, phoneExtra);
  phone.scan(helper.qrPayload(address, port));
  phone.tlsUp(h.id.der);
  return { helper, sh, phone, phoneId, hid: h.id, h, address, port };
}

/** Run one phone through TCP accept, TLS, hello; returns the challenge frame (or null when the helper sent none). */
export function helloVia(sh, phone, conn, { address = '10.0.0.5', port = 40000, der = phone.der } = {}) {
  sh.accept(conn, address);
  sh.tlsUp(conn, der, { address, port });
  const eff = sh.frame(conn, phone.helloFrame());
  return sendTo(eff, conn)[0] ?? null;
}

/** hello + reveal until the helper is in WAIT_HUMAN; returns { proof, effects } */
export function reachWaitHuman(sh, phone, conn = 1, o = {}) {
  const challenge = helloVia(sh, phone, conn, o);
  if (!challenge) throw new Error('no challenge');
  const reveal = phone.onChallenge(challenge);
  const eff = sh.frame(conn, reveal);
  const proof = sendTo(eff, conn).find((f) => f.t === 'proof');
  if (!proof) throw new Error('no proof');
  if (!phone.onProof(proof)) throw new Error('phone refused the proof');
  return { proof, effects: eff, challenge, reveal };
}

export { ref };
