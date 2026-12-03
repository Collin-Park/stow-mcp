// A reference MODEL of what any correct helper machine may do, kept outside the machine: it watches events and effects and
// raises when an effect is not justified by the events so far (only-if rules). Used by the matrix and the random walk.
import * as ref from '../../crypto/support/ref.mjs';

const TERMINAL = new Set(['FAILED', 'TESTED', 'UNTESTED']);
const NEXT = {
  LISTENING: ['LISTENING', 'WAIT_HUMAN', 'FAILED', 'REVERSE_DIAL'],
  REVERSE_DIAL: ['REVERSE_DIAL', 'REVERSE_CHALLENGED', 'FAILED'],
  REVERSE_CHALLENGED: ['REVERSE_CHALLENGED', 'WAIT_HUMAN', 'FAILED'],
  WAIT_HUMAN: ['WAIT_HUMAN', 'PENDING', 'FAILED'],
  PENDING: ['PENDING', 'PAIRED', 'FAILED'],
  PAIRED: ['PAIRED', 'TESTED', 'UNTESTED', 'FAILED'],
  FAILED: ['FAILED'], TESTED: ['TESTED'], UNTESTED: ['UNTESTED'],
};
export const normalise = (t) => { const x = String(t).replace(/[ -]/g, ''); return /^[0-9]{6}$/.test(x) ? x : null; };

export class Model {
  /** @param {{ secret: Buffer, fpH: Buffer }} o */
  constructor(o) {
    this.secret = o.secret; this.fpH = o.fpH; this.k = ref.K(o.secret, o.fpH);
    this.cert = new Map(); this.hello = new Map(); this.chal = new Map(); this.reveal = new Map();
    this.verified = null; this.code = null; this.wrong = new Set(); this.codeOk = false; this.allow = 0; this.finishes = 0;
    this.sentConfirm = 0; this.sentProof = 0; this.writes = 0; this.doneOnVerified = 0; this.started = false;
  }
  fail(msg, ctx) { throw new Error(`model: ${msg} :: ${JSON.stringify(ctx, (k, v) => (v && v.type === 'Buffer' ? Buffer.from(v.data).toString('hex').slice(0, 12) : v))}`); }

  /** call BEFORE the machine handles the event; returns a function to call with (effects, stateAfter, snapshotAfter) */
  before(event, stateBefore) {
    const e = event;
    if (e.type === 'tls_up' && e.peerCertDer) this.cert.set(e.conn, Buffer.from(e.peerCertDer));
    if (e.type === 'frame' && e.frame.t === 'hello') this.hello.set(e.conn, e.frame);
    if (e.type === 'frame' && e.frame.t === 'reveal') this.reveal.set(e.conn, e.frame);
    const wasWait = stateBefore === 'WAIT_HUMAN';
    let isRightCode = false, isWrongNew = false;
    if (e.type === 'code' && wasWait && !this.codeOk) {
      const n = normalise(e.text);
      if (n !== null && this.code !== null) { if (n === this.code) isRightCode = true; else if (!this.wrong.has(n)) isWrongNew = true; }
    }
    return (eff, after, snap) => this.after(event, stateBefore, eff, after, snap, { isRightCode, isWrongNew, n: e.type === 'code' ? normalise(e.text) : null });
  }

  after(e, before, eff, after, snap, x) {
    const ctx = { before, after, e: e.type === 'frame' ? { ...e, frame: e.frame.t } : e.type === 'timer' ? e : e.type, eff: eff.map((y) => y.type + (y.id ? `:${y.id}` : y.frame ? `:${y.frame.t}` : '')) };
    if (!NEXT[before]?.includes(after) && !(before === undefined)) this.fail(`illegal transition ${before} -> ${after}`, ctx);
    for (const y of eff) {
      if (y.type === 'send') {
        const f = y.frame;
        if (f.t === 'challenge') {
          if (!(e.type === 'frame' && e.frame.t === 'hello' && e.conn === y.conn)) this.fail('challenge without a hello event on that conn', ctx);
          const h = e.frame; const cert = this.cert.get(e.conn);
          if (!cert) this.fail('challenge to a conn with no TLS certificate', ctx);
          if (!(h.v === 1 && h.m === 'qr' && Buffer.isBuffer(h.com) && Buffer.isBuffer(h.mac0) && ref.mac0(this.k, ref.fp(cert), h.com).equals(h.mac0))) this.fail('challenge for an invalid hello (S30)', ctx);
          this.chal.set(y.conn, f.nh);
        } else if (f.t === 'proof') {
          if (!(e.type === 'frame' && e.frame.t === 'reveal' && e.conn === y.conn)) this.fail('proof without a reveal', ctx);
          const nh = this.chal.get(y.conn), h = this.hello.get(y.conn), cert = this.cert.get(y.conn), r = e.frame;
          if (!nh || !h || !cert) this.fail('proof for a conn without hello and challenge', ctx);
          const fpP = ref.fp(cert);
          if (!ref.commit(r.np).equals(h.com) || !ref.macP(this.k, fpP, this.fpH, nh, r.np).equals(r.mac)) this.fail('proof for an invalid reveal', ctx);
          if (this.sentProof++ > 0) this.fail('second proof', ctx);
          this.verified = y.conn; this.code = ref.codeP(this.k, fpP, this.fpH, nh, r.np);
          if (!ref.macH(this.k, this.fpH, fpP, r.np, nh).equals(f.mac)) this.fail('proof MAC is not macH', ctx);
        } else if (f.t === 'confirm') {
          if (!(before === 'WAIT_HUMAN' && after === 'PENDING')) this.fail('confirm outside WAIT_HUMAN -> PENDING', ctx);
          if (!(this.codeOk || x.isRightCode) || !(this.allow >= 1)) this.fail('confirm without both the right code and allow', ctx);
          if (this.sentConfirm++ > 0) this.fail('second confirm', ctx);
          const cert = this.cert.get(this.verified), nh = this.chal.get(this.verified), np = this.reveal.get(this.verified).np;
          if (!ref.confirm(this.k, ref.fp(cert), this.fpH, nh, np).equals(f.mac)) this.fail('confirm MAC wrong', ctx);
          if (y.conn !== this.verified) this.fail('confirm to another conn', ctx);
        } else this.fail(`unexpected frame type sent: ${f.t}`, ctx);
      } else if (y.type === 'write_store') {
        if (!(before === 'PENDING' && after === 'PAIRED' && e.type === 'frame' && e.frame.t === 'done' && e.conn === this.verified)) this.fail('write_store not caused by done on the verified conn in PENDING', ctx);
        if (this.writes++ > 0) this.fail('second write_store', ctx);
      } else if (y.type === 'finish') {
        if (this.finishes++ > 0) this.fail('second finish', ctx);
        if (!TERMINAL.has(after)) this.fail('finish while not terminal', ctx);
      } else if (y.type === 'link_test') {
        if (this.writes === 0) this.fail('link_test before a write', ctx);
      }
    }
    if (TERMINAL.has(before)) {
      if (eff.some((y) => y.type !== 'close')) this.fail('effects other than close in a terminal state', ctx);
      if (after !== before) this.fail('terminal state changed', ctx);
    }
    if (before === 'FAILED' || after === 'FAILED') { if (snap.secretLive) this.fail('secret live after FAILED', ctx); }
    if (['WAIT_HUMAN', 'PENDING', 'PAIRED', 'TESTED', 'UNTESTED'].includes(after) && snap.secretLive) this.fail('secret live after the reveal', ctx);
    if (after === 'PENDING' && before !== 'WAIT_HUMAN' && before !== 'PENDING') this.fail('PENDING from another state', ctx);
    if (after === 'PAIRED' && before === 'PENDING' && this.writes !== 1) this.fail('PAIRED without exactly one write_store', ctx);
    if (after === 'WAIT_HUMAN' && !['LISTENING', 'REVERSE_CHALLENGED', 'WAIT_HUMAN'].includes(before)) this.fail('WAIT_HUMAN from a wrong state', ctx);
    // human steps bookkeeping
    if (e.type === 'frame' && e.frame.t === 'allow' && before === 'WAIT_HUMAN' && e.conn === this.verified && this.allow === 0 && after !== 'FAILED') this.allow = 1;
    if (x.isRightCode) this.codeOk = true;
    if (x.isWrongNew) this.wrong.add(x.n);
    if (after === 'WAIT_HUMAN' && before === 'WAIT_HUMAN') {
      if (snap.wrongCodes !== this.wrong.size) this.fail(`wrongCodes ${snap.wrongCodes} != distinct wrong values ${this.wrong.size}`, ctx);
      if (snap.attemptsLeft !== 3 - this.wrong.size) this.fail('attemptsLeft', ctx);
      if (snap.codeOk !== this.codeOk) this.fail(`codeOk ${snap.codeOk} != ${this.codeOk}`, ctx);
      if (snap.allowSeen !== (this.allow === 1)) this.fail('allowSeen', ctx);
    }
    if (this.wrong.size >= 3 && before === 'WAIT_HUMAN' && after !== 'FAILED') this.fail('three distinct wrong codes did not fail the pairing', ctx);
    if (before === 'WAIT_HUMAN' && after === 'PENDING' && !(this.codeOk && this.allow === 1)) this.fail('PENDING without both facts', ctx);
    const conns = snap.conns;
    const peers = conns.filter((c) => c.sub === 'PEER'), chal = conns.filter((c) => c.sub === 'CHALLENGED');
    if (peers.length > 8) this.fail('PEER pool over 8', ctx);
    if (chal.length > 4 && after === 'LISTENING') this.fail('CHALLENGED over 4', ctx);
    const per = new Map();
    for (const p of peers) per.set(p.conn, 1);
  }
}
