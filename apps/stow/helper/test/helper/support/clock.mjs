// FakeClock: the exact contract of api-link-v1 section 0.2.
import { flush } from './util.mjs';

export class FakeClock {
  constructor(start = 1_700_000_000_000) {
    this._now = start;
    this._seq = 0;
    this._timers = [];
    /** Every `ms` ever passed to setTimer, in order (tests assert the named constants are used). */
    this.requested = [];
  }
  now() { return this._now; }
  setTimer(ms, cb) {
    if (typeof ms !== 'number' || !(ms >= 0)) throw new TypeError(`bad timer delay ${ms}`);
    this.requested.push(ms);
    const t = { due: this._now + ms, seq: this._seq++, cb, cancelled: false, fired: false, ms };
    this._timers.push(t);
    return { cancel: () => { t.cancelled = true; } };
  }
  /** Number of timers that are neither cancelled nor fired. */
  pending() { return this._timers.filter((t) => !t.cancelled && !t.fired).length; }
  pendingDelays() { return this._timers.filter((t) => !t.cancelled && !t.fired).map((t) => t.due - this._now); }
  _next(limit) {
    let best = null;
    for (const t of this._timers) {
      if (t.cancelled || t.fired || t.due > limit) continue;
      if (!best || t.due < best.due || (t.due === best.due && t.seq < best.seq)) best = t;
    }
    return best;
  }
  /** Contract: run due timers in due order (ties: creation order) synchronously; each sees now() == its due time. */
  advance(d) {
    const end = this._now + d;
    for (;;) {
      const t = this._next(end);
      if (!t) break;
      this._now = Math.max(this._now, t.due);
      t.fired = true;
      t.cb();
    }
    this._now = end;
  }
  /** Like advance, but lets promise continuations run between timers (so timers created after an await also run). */
  async run(d) {
    const end = this._now + d;
    await flush();
    for (;;) {
      const t = this._next(end);
      if (!t) break;
      this._now = Math.max(this._now, t.due);
      t.fired = true;
      t.cb();
      await flush();
    }
    this._now = end;
    await flush();
  }
}
