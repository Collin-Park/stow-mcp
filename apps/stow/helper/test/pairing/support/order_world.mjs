// The order checker (S46b, S144): an exhaustive exploration of frames 5 to 8 of the pairing protocol (the human steps and what follows).
// The world has: the machine under test (the helper) behind a virtual shell, an independent phone double with its own record of
// "active", two one-way message queues, the owner (who may enter the right code, distinct wrong codes, a malformed entry, tap Allow,
// cancel on the phone, press Ctrl-C at the helper), the helper's store (a write is a separate step that can be killed), a cut link,
// a helper crash, and the 300 s and 20 s timers (which may fire at any point, also right next to the confirm).
// Every reachable state is visited once (state key) and the invariants I1 to I3 are checked in every state.
import { setup, reachWaitHuman, sendTo } from './harness.mjs';
import * as ref from '../../crypto/support/ref.mjs';

// Wrong codes of the owner. The phone's own code is random per run (the certificate signature uses a random ECDSA nonce, so the
// certificate hash and with it the code change on every run) and could, with probability 3e-6, equal one of these: in that
// world the value is replaced by 999999 (a value that is wrong in that world by construction). The state key and the action names
// use the INDEX 0 to 2 of a wrong value, never the value, so the replay of a path in a fresh world (new code) visits the same states.
const WRONG = ['111111', '222222', '333333'];
export const wrongCodes = (code) => WRONG.map((x) => (x === code ? '999999' : x));

export class OrderWorld {
  /** @param {string|object} kind machine kind (see harness.makeHelper) */
  constructor(kind, seed = 'order') {
    const s = setup(kind, seed);
    this.s = s; this.sh = s.sh; this.helper = s.helper; this.phone = s.phone;
    reachWaitHuman(this.sh, this.phone, 1);
    this.wrongValues = wrongCodes(this.phone.code);
    if (this.wrongValues.includes(this.phone.code) || new Set(this.wrongValues).size !== 3) throw new Error('the wrong test values must be 3 distinct values that differ from the phone code');
    this.conn = 1;
    this.toH = []; this.toP = []; // queues of frames
    this.linkUp = true; this.helperAlive = true;
    this.owner = { tapped: false, cancelledPhone: false, ctrlC: false, right: false, wrong: new Set(), malformed: false }; // wrong: indices
    this.deliveredToH = { allow: 0, done: 0 };
    this.rightCodeDelivered = false;
    this.pendingWrite = null; this.disk = null; this.confirmSent = 0;
    this.phoneTimerPending = true; this.phoneFailedByTimer = false;
    this.keyBody = s.h.id.keyPem.replace(/-----[A-Z ]+-----|\s+/g, '').slice(0, 40);
    this.violations = [];
    this.history = [];
  }

  helperDone() { return !this.helperAlive || ['FAILED', 'TESTED', 'UNTESTED'].includes(this.helper.state); }

  actions() {
    const a = [];
    const h = this.helperAlive && !['FAILED', 'TESTED', 'UNTESTED'].includes(this.helper.state);
    if (h) {
      if (!this.owner.right) a.push('code:right');
      for (let i = 0; i < 3; i++) if (!this.owner.wrong.has(i)) a.push(`code:wrong${i}`);
      if (!this.owner.malformed) a.push('code:malformed');
      if (!this.owner.ctrlC) a.push('helper:ctrlC');
      for (const id of ['human300', 'pending20']) if (this.sh.timers.has(id)) a.push(`timer:${id}`);
      if (this.toH.length && this.linkUp) a.push('deliver:toH');
      if (this.pendingWrite) { a.push('store:commit'); a.push('store:fail'); }
    }
    if (this.helperAlive && !this.helperDone()) a.push('helper:crash');
    if (this.phone.state === 'card' && !this.owner.tapped && this.linkUp) a.push('phone:tap');
    if (!this.owner.cancelledPhone && !this.phone.active && this.phone.state !== 'failed') a.push('phone:cancel');
    if (this.phoneTimerPending && !this.phone.active && this.phone.state !== 'failed') a.push('timer:phone300');
    if (this.toP.length && this.linkUp) a.push('deliver:toP');
    if (this.linkUp) a.push('link:cut');
    return a;
  }

  feed(event) {
    const eff = this.sh.feed(event);
    for (const e of eff) {
      if (e.type === 'send') { if (this.linkUp) this.toP.push(e.frame); if (e.frame.t === 'confirm') { this.confirmSent++; this.checkConfirm(); } }
      else if (e.type === 'close') this.dropLink('helper closed');
      else if (e.type === 'write_store') {
        if (this.deliveredToH.done === 0) this.violations.push('I3: write_store before the done frame was delivered');
        if (!this.phone.active) this.violations.push('I2: the helper writes while the phone is not active');
        this.pendingWrite = e.record;
      }
    }
    // no private key in any effect before done
    if (this.deliveredToH.done === 0 && JSON.stringify(eff).includes(this.keyBody)) this.violations.push('I3: private key in an effect before done');
    return eff;
  }

  checkConfirm() {
    if (!(this.rightCodeDelivered && this.deliveredToH.allow >= 1)) this.violations.push('I1: confirm sent before both the right code and allow reached the helper');
  }

  dropLink(why) {
    if (!this.linkUp) return;
    this.linkUp = false; this.toH = []; this.toP = [];
    if (!this.phone.active) this.phone.cancel();
    void why;
  }

  apply(act) {
    this.history.push(act);
    const [kind, arg] = act.split(':');
    switch (act) {
      case 'code:right': this.owner.right = true; this.rightCodeDelivered = true; this.feed({ type: 'code', text: this.phone.code }); break;
      case 'code:wrong0': case 'code:wrong1': case 'code:wrong2': { const i = Number(act.slice(-1)); this.owner.wrong.add(i); this.feed({ type: 'code', text: this.wrongValues[i] }); break; }
      case 'code:malformed': this.owner.malformed = true; this.feed({ type: 'code', text: '12-3' }); break;
      case 'helper:ctrlC': this.owner.ctrlC = true; this.feed({ type: 'cancel' }); break;
      case 'timer:human300': case 'timer:pending20': { const id = arg; this.sh.timers.delete(id); this.feed({ type: 'timer', id }); break; }
      case 'deliver:toH': {
        const f = this.toH.shift();
        if (f.t === 'allow') this.deliveredToH.allow++;
        if (f.t === 'done') this.deliveredToH.done++;
        this.feed({ type: 'frame', conn: this.conn, frame: f });
        break;
      }
      case 'store:commit': { this.disk = this.pendingWrite; this.pendingWrite = null; this.feed({ type: 'store_done', ok: true }); break; }
      case 'store:fail': { this.pendingWrite = null; this.feed({ type: 'store_done', ok: false }); break; }
      case 'helper:crash': this.helperAlive = false; this.pendingWrite = null; this.sh.timers.clear(); break; // a write in flight is lost: the old file (none) remains
      case 'phone:tap': { this.owner.tapped = true; const f = this.phone.tapAllow(); if (f) this.toH.push(f); break; }
      case 'phone:cancel': { this.owner.cancelledPhone = true; this.phone.cancel(); this.dropLink('phone cancel'); break; }
      case 'timer:phone300': { this.phoneTimerPending = false; if (!this.phone.active) { this.phone.cancel(); this.dropLink('phone timer'); } break; }
      case 'deliver:toP': {
        const f = this.toP.shift();
        if (f.t === 'confirm') { const d = this.phone.onConfirm(f); if (d) this.toH.push(d); else this.dropLink('bad confirm'); }
        break;
      }
      case 'link:cut': this.dropLink('cut'); if (this.helperAlive && !this.helperDone()) this.feed({ type: 'closed', conn: this.conn }); break;
      default: throw new Error(`unknown action ${act}`);
    }
    this.check();
  }

  check() {
    const v = this.violations;
    if (this.phone.active) {
      if (!this.owner.tapped) v.push('I1: phone active but the owner never tapped Allow');
      if (!this.rightCodeDelivered) v.push('I1: phone active but the right code was never entered');
      if (this.deliveredToH.allow < 1) v.push('I1: phone active but the helper never received allow');
    }
    if (this.disk && !this.phone.active) v.push('I2/I3: key on the helper disk while the phone is not active');
    if (this.helperAlive && this.helper.state === 'FAILED' && this.disk) v.push('end state: helper FAILED with a key on disk');
    if (v.length) throw new Error(`violation after ${this.history.join(' ')}: ${v[0]}`);
  }

  key() {
    const sn = this.helperAlive ? this.helper.snapshot() : { state: 'DEAD' };
    return JSON.stringify([sn, this.phone.state, this.phone.active, this.toH.map((f) => f.t), this.toP.map((f) => f.t), this.linkUp, !!this.pendingWrite, !!this.disk,
      [...this.sh.timers.keys()].sort(), this.owner.right, [...this.owner.wrong].sort(), this.owner.malformed, this.owner.ctrlC, this.owner.tapped, this.owner.cancelledPhone,
      this.deliveredToH.allow, this.deliveredToH.done, this.phoneTimerPending, this.confirmSent]);
  }

  /** the terminal end-state rule of S46b */
  endCheck() {
    const phoneActive = this.phone.active;
    const helperHoldsKey = !!this.disk;
    if (helperHoldsKey && !phoneActive) throw new Error(`end state not allowed: helper holds a key, phone is ${this.phone.state}; path ${this.history.join(' ')}`);
  }
}

/** Visit every reachable state once. Returns { states, edges, terminal, endStates } or throws on the first violation (with the path). */
export function explore(kind, { maxDepth = 24, seed = 'order' } = {}) {
  const replay = (path) => { const w = new OrderWorld(kind, seed); for (const a of path) w.apply(a); return w; };
  const root = new OrderWorld(kind, seed);
  const seen = new Set([root.key()]);
  let frontier = [[]];
  let edges = 0, terminal = 0;
  const endStates = new Set();
  for (let depth = 0; depth < maxDepth && frontier.length; depth++) {
    const next = [];
    for (const path of frontier) {
      const w = replay(path);
      const acts = w.actions();
      if (acts.length === 0) { terminal++; w.endCheck(); endStates.add(`${w.phone.active ? 'phone-active' : 'phone-' + w.phone.state}/${w.disk ? 'helper-key' : 'helper-none'}`); }
      for (const a of acts) {
        edges++;
        const w2 = replay([...path, a]);
        const k = w2.key();
        if (!seen.has(k)) { seen.add(k); next.push([...path, a]); }
      }
    }
    frontier = next;
    if (depth === maxDepth - 1 && frontier.length) throw new Error('exploration did not finish within the depth limit');
  }
  return { states: seen.size, edges, terminal, endStates: [...endStates].sort() };
}
