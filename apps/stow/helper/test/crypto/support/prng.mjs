// Seeded PRNG for property tests (SHA-256 counter blocks). Every property test prints its seed.
import crypto from 'node:crypto';

export class Prng {
  /** @param {string} seed */
  constructor(seed) { this.seed = String(seed); this.i = 0; this.buf = Buffer.alloc(0); }
  bytes(n) {
    const out = Buffer.alloc(n);
    let o = 0;
    while (o < n) {
      if (this.buf.length === 0) {
        this.buf = crypto.createHash('sha256').update(`${this.seed}:${this.i++}`).digest();
      }
      const take = Math.min(n - o, this.buf.length);
      this.buf.copy(out, o, 0, take);
      this.buf = this.buf.subarray(take);
      o += take;
    }
    return out;
  }
  /** integer in [0, n), n up to 2^48 */
  int(n) { return this.bytes(6).readUIntBE(0, 6) % n; }
  pick(arr) { return arr[this.int(arr.length)]; }
  chance(p) { return this.int(1000000) < p * 1000000; }
  /** a function usable as `randomBytes` */
  source() { return (n) => this.bytes(n); }
}

/** Seed from the environment (STOW_TEST_SEED) or a fixed default; printed by the callers. */
export function seedFor(label) {
  return `${process.env.STOW_TEST_SEED ?? 'stow-link-blind'}/${label}`;
}
