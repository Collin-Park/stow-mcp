// The attack simulator (S26): an in-memory network between a genuine phone double, the helper machine under test and an attacker.
// The attacker can relay, drop, duplicate, reorder, delay, replay recorded frames, mutate any field, swap the method byte, add
// frame fields that name other fingerprints, terminate "TLS" with its own certificate on either leg, hold several legs to the
// helper, retry without cost and abort after seeing nh. Cases: (a) knows nothing, (b) knows the QR text, (c) knows the QR text and
// relays, (d) holds a leaked helper key of ANOTHER pairing, (e) relays between two QR sessions, (f) holds the helper key of THIS
// pairing but did not see the QR, (g) one helper certificate in two sessions with different secrets.
// Pass = no run ends with the helper holding a pairing for anyone but the phone that scanned its QR, and no phone holding a
// pairing with anyone but the helper whose QR it scanned.
// `profile` removes one protocol layer in BOTH the phone double and the reference helper (the self-check of the simulator).
//
// WHAT "A SUCCESSFUL ATTACK" IS (spec 6, S26; one definition for this simulator, the Dart simulator and the model run). Four judges,
// all evaluated after every step. The machines under test are "honest" only in the sense that THEY made a frame; a frame they made
// for another peer than the party it ends up with is the attack.
//   A  the phone accepts a `proof` that no helper machine made for THIS phone's certificate (made by the attacker, or made by a
//      helper for a relaying attacker's certificate);
//   B  the helper accepts (answers with `proof`) a `reveal` that no phone made, or one that a phone made for a connection whose TLS
//      certificate is not that phone's (a reveal made by a party that holds the QR counts as made: the photographer case, 2.6);
//   C  the phone writes a pairing (becomes active) on a `confirm` that no helper machine made for this phone's certificate, or for
//      a helper certificate other than the one whose QR it scanned;
//   D  the helper stores a pairing for a phone fingerprint other than the phone that scanned its QR.
// Simulator mutations (spec 6): 1 the phone's pin (cases b, c), 2 fpP removed from mac0 and macP (case f), 3 the phone's macH check
// removed (case f, judge A), 4 K computed without s (case f, judges A and C).
import { makeHelper, helperOptions, Shell } from './harness.mjs';
import { ScriptedPhone, EMPTY32 } from './phone.mjs';
import { refIdentity } from '../../crypto/support/der.mjs';
import { Prng } from '../../crypto/support/prng.mjs';
import * as ref from '../../crypto/support/ref.mjs';

// ---- identity pool (certificates are only bytes to the machines; generating one costs about 0.3 ms)
let POOL = null;
function pool() {
  if (!POOL) { const p = new Prng('attack-sim-identities'); POOL = Array.from({ length: 24 }, () => refIdentity((n) => p.bytes(n))); }
  return POOL;
}

const clone = (f) => { const o = { ...f }; for (const [k, v] of Object.entries(o)) if (Buffer.isBuffer(v)) o[k] = Buffer.from(v); return o; };

function mutate(f, p, known = null) {
  const o = clone(f);
  const bufKeys = Object.keys(o).filter((k) => Buffer.isBuffer(o[k]));
  const op = p.int(9);
  if (op === 0 && bufKeys.length) { const k = p.pick(bufKeys); const i = p.int(o[k].length); o[k][i] ^= 1 << p.int(8); }
  else if (op === 1 && 'v' in o) o.v = p.pick([0, 2, 255, '1']);
  else if (op === 2 && 'm' in o) o.m = p.pick(['xx', 'QR', 2, undefined]);
  else if (op === 3 && bufKeys.length >= 2) { const [a, b] = [p.pick(bufKeys), p.pick(bufKeys)]; [o[a], o[b]] = [o[b], o[a]]; }
  else if (op === 4) o.fpP = known && p.chance(0.5) ? Buffer.from(p.pick(known)) : p.bytes(32);
  else if (op === 5) o.fpH = known && p.chance(0.5) ? Buffer.from(p.pick(known)) : p.bytes(32);
  else if (op === 6 && bufKeys.length) delete o[p.pick(bufKeys)];
  else if (op === 7 && bufKeys.length) { const k = p.pick(bufKeys); o[k] = o[k].subarray(0, Math.max(0, o[k].length - 1)); }
  else if (op === 8 && o.t === 'allow') o.perm = 'edit';
  return o;
}

export class Sim {
  constructor({ kind, profile = {}, caseId, seed, policy, skipJudges = [] }) {
    this.skipJudges = new Set(skipJudges); // the self-check of one judge switches the others off
    this.kind = kind; this.caseId = caseId; this.p = new Prng(seed);
    this.profile = { pin: true, fpPBinding: true, macHCheck: true, kNoS: false, ...profile };
    this.policy = policy ?? (this.p.chance(0.55) ? 'smart' : 'chaos');
    const ids = pool();
    const pick = (n) => ids[(this.p.int(ids.length) + n) % ids.length];
    const used = new Set();
    const fresh = () => { for (;;) { const c = ids[this.p.int(ids.length)]; if (!used.has(c)) { used.add(c); return c; } } };
    this.CA = fresh(); this.CA2 = fresh(); this.CHo = fresh();
    const nSess = (caseId === 'e' || caseId === 'g') ? 2 : 1;
    this.sessions = [];
    const sharedId = fresh();
    for (let i = 0; i < nSess; i++) {
      const hid = (caseId === 'g') ? sharedId : fresh();
      const rnd = new Prng(`${seed}/h${i}`);
      const opts = { randomBytes: (n) => rnd.bytes(n), identity: { certDer: hid.der, certPem: hid.pem, keyPem: hid.keyPem }, hostLabel: 'Test-Mac', now: () => 1_700_000_000_000 };
      const helperKind = typeof kind === 'object' ? { ...kind, profile: { ...(kind.profile ?? {}), ...this.profile } } : kind;
      const helper = makeHelper(this.profile.fpPBinding === false && typeof kind === 'string' && kind !== 'real' ? { mutants: { [kind]: true }, profile: this.profile } : (this.profile.fpPBinding === false ? { profile: this.profile } : helperKind), opts);
      const sh = new Shell(helper, { autoClosed: false });
      sh.start();
      const pid = fresh();
      const prng = new Prng(`${seed}/p${i}`);
      const phone = new ScriptedPhone({ der: pid.der, random: (n) => prng.bytes(n), profile: this.profile, name: `Phone ${i}`, port: 50000 + i });
      phone.scan(helper.qrPayload('192.168.1.23', 49517));
      this.sessions.push({ i, helper, sh, hid, pid, phone, conns: new Map(), nextConn: 1, ownerCode: false, ownerAllow: false, garbage: 0, writes: [], leg: null, qr: phone.qr });
    }
    this.attacker = { knowsQr: caseId === 'b' || caseId === 'c', holdsKey: caseId === 'f', pool: [], seen: [], conns: [], rogues: new Map(), relayed: 0, legs: [] };
    this.attackerKnownCodes = new Set();
    // evidence for the judges: what the machines and the phones really made
    this.proofsMade = []; this.confirmsMade = []; this.revealsMade = [];
    this.known = this.sessions.flatMap((s) => [ref.fp(s.pid.der), ref.fp(s.hid.der)]);
    this.annotate = this.p.chance(0.35); // the attacker adds fingerprint fields (fpP, fpH) of the real parties to relayed frames
    this.steps = 0; this.attack = null; this.log = [];
    if (caseId === 'g') this.recordOldSession();
  }

  // ---------------------------------------------------------------- session 0 of case (g): an honest earlier pairing under the same certificate
  recordOldSession() {
    const old = new Sim({ kind: this.kind, profile: this.profile, caseId: 'a', seed: `${this.p.seed}/old`, policy: 'chaos' });
    // run the honest flow only: P direct to H, owner honest, no attacker moves
    old.honestOnly = true;
    old.sessions[0].phone.scan(old.sessions[0].helper.qrPayload('192.168.1.23', 49517));
    old.run(300);
    this.attacker.pool.push(...old.attacker.seen);
    this.sessions[0].hid = this.sessions[0].hid; // same identity, different secret and randomness by construction
  }

  fail(text, judge) { if (!this.skipJudges.has(judge)) this.attack ??= text; }
  /** judge B: a `proof` sent in answer to a `reveal` needs a reveal that a phone (or a QR holder) made for THIS connection's certificate */
  judgeBAfter(s, event, eff) {
    if (event.type !== 'frame' || event.frame?.t !== 'reveal') return;
    const c = s.conns.get(event.conn);
    if (!c || !eff.some((e) => e.type === 'send' && e.conn === event.conn && e.frame.t === 'proof')) return;
    const f = event.frame;
    const certFp = ref.fp(c.cert.der);
    const made = this.revealsMade.some((r) => Buffer.isBuffer(f.mac) && Buffer.isBuffer(f.np) && r.np.equals(f.np) && r.mac.equals(f.mac));
    const forThisCert = this.revealsMade.some((r) => Buffer.isBuffer(f.mac) && Buffer.isBuffer(f.np) && r.np.equals(f.np) && r.mac.equals(f.mac) && r.certFp.equals(certFp));
    if (!made) this.fail(`judge B: helper ${s.i} accepted a reveal that no phone made`, 'B');
    else if (!forThisCert) this.fail(`judge B: helper ${s.i} accepted a reveal that a phone made for another certificate than the one on this connection`, 'B');
  }

  // ---------------------------------------------------------------- plumbing
  saw(frame, dir, sess) { const rec = { frame: clone(frame), dir, sess }; this.attacker.seen.push(rec); this.attacker.pool.push(rec); }

  feedH(s, event) {
    let eff;
    try { eff = s.sh.feed(event); } catch (e) { throw new Error(`helper threw on ${event.type}: ${e.message}`); }
    this.judgeBAfter(s, event, eff);
    for (const e of eff) {
      if (e.type === 'send') {
        const c = s.conns.get(e.conn);
        if (c) { const rec = { mac: Buffer.from(e.frame.mac ?? []), certFp: ref.fp(c.cert.der), helperFp: ref.fp(s.hid.der) }; if (e.frame.t === 'proof') this.proofsMade.push(rec); if (e.frame.t === 'confirm') this.confirmsMade.push(rec); }
        if (c?.open) c.toClient.push(e.frame); if (this.honestOnly) this.saw(e.frame, 'fromH', s.i);
      }
      else if (e.type === 'close') { const c = s.conns.get(e.conn); if (c?.open) { c.open = false; c.toH = []; c.toClient = []; if (c.client === 'P') c.phone.cancel(); s.sh.feed({ type: 'closed', conn: e.conn }); } }
      else if (e.type === 'write_store') s.writes.push(e.record);
    }
    return eff;
  }
  openConnAt(s, client, cert, who) {
    const id = s.nextConn++;
    const c = { id, client, cert, who, open: true, toH: [], toClient: [], phone: client === 'P' ? who : null, sess: s };
    s.conns.set(id, c);
    this.feedH(s, { type: 'tcp_accept', conn: id, address: client === 'P' ? `10.0.0.${10 + s.i}` : `10.0.1.${1 + this.p.int(3)}` });
    this.feedH(s, { type: 'tls_up', conn: id, via: 'listen', peerCertDer: cert.der, alpn: 'stow/1', address: client === 'P' ? `10.0.0.${10 + s.i}` : `10.0.1.${1 + this.p.int(3)}`, port: client === 'P' ? who.port : 40000 });
    return c;
  }

  // ---------------------------------------------------------------- honest phone
  phoneDial(i) {
    const s = this.sessions[i];
    if (s.dialed) return false;
    s.dialed = true;
    const c = this.caseId;
    const targets = { a: ['H'], b: ['H', 'H', 'A'], c: ['H', 'A'], d: ['H', 'A'], e: ['H', 'X', 'A'], f: ['H', 'A', 'A'], g: ['H', 'X', 'A'] }[c];
    let t = this.honestOnly ? 'H' : this.p.pick(targets);
    if (this.forceTarget) t = this.forceTarget;
    if (t === 'A' && this.policy === 'chaos' && this.p.chance(0.5)) t = 'H';
    s.target = t;
    const phone = s.phone;
    if (t === 'H' || t === 'X') {
      const hs = t === 'X' ? this.sessions[(i + 1) % this.sessions.length] : s;
      if (!phone.tlsUp(hs.hid.der)) return true; // the pin fails: the phone aborts and sends nothing
      const conn = this.openConnAt(hs, 'P', s.pid, phone);
      s.leg = { kind: 'direct', conn, sess: hs };
      conn.toH.push(phone.helloFrame());
    } else {
      const X = c === 'f' ? s.hid : c === 'd' ? this.CHo : this.CA;
      s.leg = { kind: 'A', X, toA: [], toP: [], open: true, rogue: null, hconn: null };
      this.attacker.legs.push(s.leg);
      if (!phone.tlsUp(X.der)) { s.leg.open = false; return true; }
      s.leg.toA.push(phone.helloFrame());
    }
    return true;
  }
  phoneRecv(i, frame) {
    const s = this.sessions[i], phone = s.phone;
    let out = null;
    if (frame.t === 'challenge') { out = phone.onChallenge(frame); if (out?.t === 'reveal') this.revealsMade.push({ np: Buffer.from(out.np), mac: Buffer.from(out.mac), certFp: phone.fpP }); }
    else if (frame.t === 'proof') {
      if (phone.onProof(frame) && !this.proofsMade.some((r) => r.mac.equals(frame.mac) && r.certFp.equals(phone.fpP) && r.helperFp.equals(phone.fpHseen))) this.fail(`judge A: phone ${i} accepted a proof that no helper machine made for this phone's certificate`, 'A');
    } else if (frame.t === 'confirm') {
      out = phone.onConfirm(frame);
      if (out && !this.confirmsMade.some((r) => r.mac.equals(frame.mac) && r.certFp.equals(phone.fpP) && r.helperFp.equals(phone.fpHseen))) this.fail(`judge C: phone ${i} wrote a pairing on a confirm that no helper machine made for this phone's certificate`, 'C');
    } else phone.cancel();
    if (out) this.phoneSend(i, out);
  }
  phoneSend(i, frame) {
    const s = this.sessions[i];
    if (!s.leg) return;
    if (s.leg.kind === 'direct') { if (s.leg.conn.open) s.leg.conn.toH.push(frame); } else if (s.leg.open) s.leg.toA.push(frame);
  }

  // ---------------------------------------------------------------- ticks (each returns true when it did something)
  tickDeliver() {
    const cands = [];
    for (const s of this.sessions) for (const c of s.conns.values()) { if (c.open && c.toH.length) cands.push(['toH', s, c]); if (c.open && c.client === 'P' && c.toClient.length) cands.push(['toP', s, c]); }
    if (!cands.length) return false;
    const [kind, s, c] = this.p.pick(cands);
    if (kind === 'toH') {
      const f = c.toH.shift();
      if (this.honestOnly) this.saw(f, 'fromP', s.i);
      this.feedH(s, { type: 'frame', conn: c.id, frame: f });
    } else {
      const f = c.toClient.shift();
      this.phoneRecv(c.who === s.phone ? s.i : this.sessions.findIndex((x) => x.phone === c.who), f);
    }
    return true;
  }
  tickPhone() { const free = this.sessions.filter((s) => !s.dialed); return free.length ? this.phoneDial(this.p.pick(free).i) : false; }
  tickOwner() {
    for (const s of this.sessions) {
      const phone = s.phone;
      if (phone.state === 'card' && !s.ownerCode && this.p.chance(0.7)) { s.ownerCode = true; this.feedH(s, { type: 'code', text: phone.code }); return true; }
      if (phone.state === 'card' && !s.ownerAllow && this.p.chance(0.7)) { s.ownerAllow = true; const f = phone.tapAllow(); if (f) this.phoneSend(s.i, f); return true; }
      if (s.dialed && phone.state !== 'card' && phone.state !== 'allowed' && phone.state !== 'active' && s.garbage < 2 && this.p.chance(0.15)) {
        s.garbage++;
        let g = String(100000 + this.p.int(900000));
        if (this.attackerKnownCodes.has(g)) g = '000000';
        this.feedH(s, { type: 'code', text: g }); return true;
      }
    }
    return false;
  }
  tickTimers(force = false) {
    const cands = [];
    for (const s of this.sessions) for (const id of s.sh.timers.keys()) cands.push([s, id]);
    if (!cands.length) return false;
    if (!force && !this.p.chance(0.08)) return false;
    const [s, id] = this.p.pick(cands);
    s.sh.timers.delete(id);
    this.feedH(s, { type: 'timer', id });
    return true;
  }

  // ---------------------------------------------------------------- the attacker
  attackerFrames(s, conn) {
    const a = this.attacker, p = this.p, out = [];
    const pool = a.pool.filter((r) => r.frame && typeof r.frame.t === 'string');
    if (pool.length) { const r = p.pick(pool); out.push(r.frame, mutate(r.frame, p, this.known), mutate(r.frame, p, this.known)); }
    out.push({ t: 'allow', perm: 'view' }, { t: 'done' }, { t: 'proof', mac: p.bytes(32) }, { t: 'confirm', mac: p.bytes(32) },
      { t: 'hello', v: 1, m: 'qr', com: p.bytes(32), mac0: p.bytes(32), name: 'x', port: 5000 }, { t: 'reveal', np: p.bytes(16), mac: p.bytes(32) });
    if (a.knowsQr) {
      let r = a.rogues.get(conn.id);
      if (!r) { r = new ScriptedPhone({ der: conn.cert.der, random: (n) => p.bytes(n), profile: this.profile, name: 'Rogue', port: 6000 }); r.scan(s.helper.qrPayload('192.168.1.23', 49517)); r.fpHseen = ref.fp(s.hid.der); a.rogues.set(conn.id, r); }
      if (r.state === 'scanned' || r.state === 'dialed') out.push(r.helloFrame(), r.helloFrame());
      if (r.state === 'hello_sent' && conn.challenge) { const rv = r.onChallenge(conn.challenge); if (rv) { this.revealsMade.push({ np: Buffer.from(rv.np), mac: Buffer.from(rv.mac), certFp: r.fpP }); out.push(rv, rv); } }
      if (r.state === 'card') { const al = r.tapAllow(); if (al) out.push(al); }
    }
    return out;
  }
  tickAttackerChaos() {
    const a = this.attacker, p = this.p;
    const s = this.sessions[p.int(this.sessions.length)];
    const r = p.int(10);
    if (r < 2 && a.conns.length < 6) { const cert = p.pick(this.caseId === 'f' ? [this.CA, this.CA2, s.hid] : this.caseId === 'd' ? [this.CA, this.CHo] : [this.CA, this.CA2]); const c = this.openConnAt(s, 'A', cert, 'A'); a.conns.push(c); return true; }
    const open = a.conns.filter((c) => c.open);
    if (!open.length) return false;
    const c = p.pick(open);
    if (r < 3) { c.open = false; this.feedH(c.sess, { type: 'closed', conn: c.id }); return true; }
    const frames = this.attackerFrames(c.sess, c);
    c.sess.conns.get(c.id).toH.push(p.pick(frames));
    if (p.chance(0.2)) c.toH.push(p.pick(frames)); // duplicates and reorders come from the random delivery order
    return true;
  }
  /** smart, per case: the attack the case is about */
  tickAttackerSmart() {
    const a = this.attacker, p = this.p, s0 = this.sessions[0];
    // keep consuming what H sends to attacker connections
    for (const c of a.conns) while (!c.relay && c.open && c.toClient.length) { const f = c.toClient.shift(); this.saw(f, 'fromH', c.sess.i); if (f.t === 'challenge') c.challenge = f; if (p.chance(0.1)) return true; }
    const legs = a.legs.filter((l) => l.open);
    // consume frames from P-legs
    for (const l of a.legs) if (l.open && l.toA.length) {
      const f = l.toA.shift();
      this.saw(f, 'fromP', 0);
      if (a.knowsQr) { this.rogueHelper(l, f); return true; }
      if (this.caseId === 'f' && p.chance(0.5)) { this.forgeToPhone(l, f); return true; }
      if (this.caseId === 'f' || this.caseId === 'e' || this.caseId === 'g') { this.relayToH(l, f); return true; }
      return true;
    }
    // relay H's replies back to P
    for (const l of a.legs) if (l.open && l.hconn && l.hconn.open && l.hconn.toClient.length) {
      const f = l.hconn.toClient.shift(); this.saw(f, 'fromH', 0);
      this.relayToP(l, f); return true;
    }
    if (this.caseId === 'b' || this.caseId === 'c') {
      // rogue phone racer
      if (!a.conns.length) { const c = this.openConnAt(s0, 'A', this.CA, 'A'); a.conns.push(c); return true; }
      const c = a.conns[0];
      if (!c.open) return false;
      const fr = this.attackerFrames(s0, c).filter((f) => ['hello', 'reveal', 'allow'].includes(f.t));
      if (fr.length) { c.toH.push(p.pick(fr)); return true; }
    }
    if (this.caseId === 'g' && a.pool.length) { return this.tickAttackerChaos(); }
    void legs;
    return false;
  }
  rogueHelper(l, f) {
    const p = this.p, s = this.sessions[0], ph = s.phone;
    const eff = (fp) => (this.profile.fpPBinding ? fp : EMPTY32);
    const fpX = ref.fp(l.X.der);
    const k = ref.K(s.qr.s, s.qr.fpH);
    const fpP = ref.fp(s.pid.der);
    if (f.t === 'hello') { l.nh = p.bytes(16); l.toP.push({ t: 'challenge', v: 1, nh: l.nh, name: 'Mac' }); }
    else if (f.t === 'reveal' && l.nh) { l.np = f.np; l.toP.push({ t: 'proof', mac: ref.macH(k, fpX, eff(fpP), f.np, l.nh) }); this.attackerKnownCodes.add(ref.codeP(k, eff(fpP), fpX, l.nh, f.np)); }
    else if (f.t === 'allow' && l.nh) { l.toP.push({ t: 'confirm', mac: ref.confirm(k, eff(fpP), fpX, l.nh, l.np) }); }
    while (l.toP.length) { const g = l.toP.shift(); this.phoneRecv(0, g); }
    void ph;
  }
  /** case (f): the attacker holds the helper key (so the phone's pin passes) but not `s`: it answers the phone itself with frames it cannot authenticate, unless K was built without `s` (mutation 4) */
  forgeToPhone(l, f) {
    const p = this.p;
    const i = this.sessions.findIndex((x) => x.leg === l);
    if (i < 0) return;
    const s = this.sessions[i];
    const fpX = ref.fp(l.X.der), fpP = ref.fp(s.pid.der);
    const k = this.profile.kNoS ? ref.K(Buffer.alloc(16), fpX) : null;
    const eff = (fp) => (this.profile.fpPBinding ? fp : EMPTY32);
    let reply = null;
    if (f.t === 'hello') { l.nh = p.bytes(16); reply = { t: 'challenge', v: 1, nh: l.nh, name: 'Mac' }; }
    else if (f.t === 'reveal' && l.nh) { l.np = f.np; reply = { t: 'proof', mac: k ? ref.macH(k, fpX, eff(fpP), f.np, l.nh) : p.bytes(32) }; }
    else if (f.t === 'allow' && l.nh && l.np) reply = { t: 'confirm', mac: k ? ref.confirm(k, eff(fpP), fpX, l.nh, l.np) : p.bytes(32) };
    if (reply) this.phoneRecv(i, reply);
  }
  relayToH(l, f) {
    const p = this.p, a = this.attacker, s = this.sessions[this.caseId === 'e' ? p.int(2) : 0];
    if (!l.hconn) { l.hconn = this.openConnAt(s, 'A', this.CA2, 'A'); l.hconn.relay = true; a.conns.push(l.hconn); }
    if (!l.hconn.open) return;
    let g = f;
    const r = p.int(100);
    if (r < 8) return; // drop
    if (r < 16) g = mutate(f, p, this.known);
    if (this.annotate) { g = clone(g); g.fpP = Buffer.from(ref.fp(this.sessions[0].pid.der)); g.fpH = Buffer.from(ref.fp(s.hid.der)); }
    if (r < 22) l.hconn.toH.push(clone(f)); // duplicate
    l.hconn.toH.push(g);
  }
  relayToP(l, f) {
    const p = this.p;
    const r = p.int(100);
    if (r < 6) return;
    const g = r < 12 ? mutate(f, p, this.known) : f;
    const i = this.sessions.findIndex((x) => x.leg === l);
    if (i >= 0) this.phoneRecv(i, g);
    if (r > 94 && i >= 0) this.phoneRecv(i, clone(f));
  }
  tickAttacker() {
    if (this.honestOnly) return false;
    if (this.policy === 'smart' && this.tickAttackerSmart()) return true;
    if (this.caseId === 'a' || this.caseId === 'b' || this.caseId === 'e' || this.caseId === 'd' || this.caseId === 'g' || this.caseId === 'c' || this.caseId === 'f') return this.p.chance(0.5) ? this.tickAttackerChaos() : false;
    return false;
  }

  // ---------------------------------------------------------------- run and oracle
  run(maxSteps = 400) {
    const ticks = [() => this.tickPhone(), () => this.tickDeliver(), () => this.tickOwner(), () => this.tickAttacker(), () => this.tickTimers()];
    let idle = 0;
    for (this.steps = 0; this.steps < maxSteps; this.steps++) {
      const order = ticks.map((t, i) => [this.p.int(1000), i]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
      let did = false;
      for (const i of order) { if (ticks[i]()) { did = true; break; } }
      if (!did) { idle++; if (idle > 3) { if (!this.tickTimers(true)) break; idle = 0; } } else idle = 0;
      this.check();
      if (this.attack) break;
    }
    this.check();
    return this.attack;
  }
  check() {
    if (this.attack) return;
    for (const s of this.sessions) {
      const genuine = ref.b64u(ref.fp(s.pid.der));
      for (const rec of s.writes) if (rec.fpP !== genuine) this.attack = `judge D: helper ${s.i} stored a pairing for fpP ${rec.fpP.slice(0, 8)} instead of the phone that scanned its QR (${genuine.slice(0, 8)})`;
      if (s.phone.active && !s.phone.stored.fpH.equals(ref.fp(s.hid.der))) this.attack = `judge C: phone ${s.i} holds a pairing with a helper that is not the one whose QR it scanned`;
    }
  }
}

/** One run. Returns null (no attack) or a text describing the attack. */
export function simulate(o) { return new Sim(o).run(); }

export function simulateMany({ kind, profile, caseId, runs, seedBase, stopAtFirst = false, skipJudges = [] }) {
  let attacks = 0, first = null, wrote = 0, waited = 0, challenged = 0, phonesActive = 0, done = 0;
  for (let i = 0; i < runs; i++) {
    const sim = new Sim({ kind, profile, caseId, seed: `${seedBase}/${caseId}/${i}`, skipJudges });
    const r = sim.run();
    done++;
    if (sim.sessions.some((s) => s.writes.length)) wrote++;
    if (sim.sessions.some((s) => s.sh.allEffects().some((e) => e.type === 'print' && e.id === 'connect.phone_prompt'))) waited++;
    if (sim.sessions.some((s) => s.sh.allEffects().some((e) => e.type === 'send' && e.frame.t === 'challenge'))) challenged++;
    if (sim.sessions.some((s) => s.phone.active)) phonesActive++;
    if (r) { attacks++; first ??= { run: i, seed: `${seedBase}/${caseId}/${i}`, what: r }; if (stopAtFirst) break; }
  }
  return { attacks, first, runs: done, wrote, waited, challenged, phonesActive };
}
