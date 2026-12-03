// The independent phone double (spec 2.4, 2.5): written from the spec and Appendix B only (../../crypto/support/ref.mjs),
// never from src/. It plays the phone's side of pairing frames 1 to 8 and keeps the phone's own record of what it has verified.
// `profile` removes ONE protocol layer, for the self-check of the simulator (deliberately broken doubles):
//   pin: false          the phone does not compare the helper's certificate with the QR (layer "pin on fpH")
//   fpPBinding: false   fpP is not an input of mac0, macP, macH, confirm and codeP (both sides must be built the same way)
//   macHCheck: false    the phone does not verify the helper's proof (simulator mutation 3 of spec 6, judge A)
//   kNoS: true          K is derived without the secret s (a 16-byte zero value stands for "no secret"; both sides built the same way; mutation 4, judges A and C)
import * as ref from '../../crypto/support/ref.mjs';

export const EMPTY32 = Buffer.alloc(32);

export function parseQr(text) {
  const m = /^STOW1\|([A-Za-z0-9_-]{43})\|([A-Za-z0-9_-]{22})\|(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(text);
  if (!m) throw new Error(`not a payload: ${text}`);
  return { fpH: Buffer.from(m[1], 'base64url'), s: Buffer.from(m[2], 'base64url'), ip: m[3], port: Number(m[4]) };
}

export class ScriptedPhone {
  /** @param {{ der: Buffer, name?: string, port?: number, random: (n:number)=>Uint8Array, profile?: object }} o */
  constructor(o) {
    this.der = Buffer.from(o.der);
    this.fpP = ref.fp(this.der);
    this.name = o.name ?? 'Test Phone';
    this.port = o.port ?? 50000;
    this.random = o.random;
    this.profile = { pin: true, fpPBinding: true, macHCheck: true, kNoS: false, ...(o.profile ?? {}) };
    this.reset();
  }
  reset() {
    this.qr = null; this.k = null; this.np = null; this.com = null; this.nh = null;
    this.fpHseen = null;
    this.state = 'idle'; // idle, dialed, hello_sent, revealed, card, allowed, active, failed
    this.codeValue = null;
    this.stored = null; // { fpH } once active
  }
  fpPeff() { return this.profile.fpPBinding ? this.fpP : EMPTY32; }
  scan(qrText) { this.qr = parseQr(qrText); this.state = 'scanned'; }
  /** The TLS connection is up and the helper presented `helperDer`. Returns false when the pin check fails (the phone sends nothing). */
  tlsUp(helperDer) {
    const seen = ref.fp(helperDer);
    if (this.profile.pin && !seen.equals(this.qr.fpH)) { this.state = 'failed'; return false; }
    this.fpHseen = seen;
    this.state = 'dialed';
    return true;
  }
  /** K: the QR's fpH is the salt (the phone uses the QR value; spec 2.1). */
  helloFrame() {
    this.k = ref.K(this.profile.kNoS ? Buffer.alloc(16) : this.qr.s, this.qr.fpH);
    this.np = Buffer.from(this.random(16));
    this.com = ref.commit(this.np);
    this.state = 'hello_sent';
    return { t: 'hello', v: 1, m: 'qr', com: this.com, mac0: ref.mac0(this.k, this.fpPeff(), this.com), name: this.name, port: this.port };
  }
  onChallenge(f) {
    if (this.state !== 'hello_sent' || f.t !== 'challenge' || f.v !== 1 || !Buffer.isBuffer(f.nh) || f.nh.length !== 16) { this.state = 'failed'; return null; }
    this.nh = f.nh;
    this.state = 'revealed';
    return { t: 'reveal', np: this.np, mac: ref.macP(this.k, this.fpPeff(), this.fpHseen, this.nh, this.np) };
  }
  /** Returns true when the proof verifies; the card (with the code) is then shown. */
  onProof(f) {
    if (this.state !== 'revealed' || f.t !== 'proof') { this.state = 'failed'; return false; }
    const want = ref.macH(this.k, this.fpHseen, this.fpPeff(), this.np, this.nh);
    if (this.profile.macHCheck && (!Buffer.isBuffer(f.mac) || !f.mac.equals(want))) { this.state = 'failed'; return false; }
    this.acceptedProof = f.mac;
    this.codeValue = ref.codeP(this.k, this.fpPeff(), this.fpHseen, this.nh, this.np);
    this.state = 'card';
    return true;
  }
  get code() { return this.codeValue; }
  tapAllow() {
    if (this.state !== 'card') return null;
    this.state = 'allowed';
    return { t: 'allow', perm: 'view' };
  }
  /** The phone writes "active" only after a valid confirm; then it sends done. */
  onConfirm(f) {
    if (this.state !== 'allowed' && this.state !== 'card') { this.state = 'failed'; return null; }
    // a confirm that arrives before the owner tapped Allow is not valid for this phone: it never sent allow
    if (this.state !== 'allowed') { this.state = 'failed'; return null; }
    const want = ref.confirm(this.k, this.fpPeff(), this.fpHseen, this.nh, this.np);
    if (f.t !== 'confirm' || !Buffer.isBuffer(f.mac) || !f.mac.equals(want)) { this.state = 'failed'; return null; }
    this.state = 'active';
    this.stored = { fpH: this.fpHseen };
    return { t: 'done' };
  }
  cancel() { if (this.state !== 'active') this.state = 'failed'; }
  get active() { return this.state === 'active'; }
}
