// Reference functions of spec Appendix B, copied from the spec text (module `ref.mjs`). Independent of src/.
// Used by the crypto tests as oracle and by the pairing tests as the building blocks of the phone double.
import crypto from 'node:crypto';

export const sha = (...b) => crypto.createHash('sha256').update(Buffer.concat(b.map((x) => Buffer.from(x)))).digest();
export const hmac = (k, m) => crypto.createHmac('sha256', k).update(m).digest();
export const enc = (...f) => Buffer.concat(f.map((x) => {
  const b = typeof x === 'string' ? Buffer.from(x, 'utf8') : Buffer.from(x);
  if (b.length > 65535) throw new RangeError('enc field longer than 65535 bytes');
  const h = Buffer.alloc(2); h.writeUInt16BE(b.length); return Buffer.concat([h, b]);
}));
export const hkdf = (ikm, salt, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));
export const code6 = (buf) => String(buf.readUIntBE(0, 6) % 1000000).padStart(6, '0');
export const M_QR = Buffer.from([1]);
export const b64u = (b) => Buffer.from(b).toString('base64url');
export const fp = (der) => sha(der);
export const shortId = (f) => Buffer.from(f).subarray(0, 4).toString('hex').replace(/(.{4})(.{4})/, '$1 $2');
export const longId = (f) => Buffer.from(f).subarray(0, 8).toString('hex');
export const commit = (np) => sha(enc('stow/v1/commit', M_QR, np));
export const K = (s, fpH) => hkdf(s, fpH, enc('stow/v1/pair', M_QR), 32);
export const mac0 = (k, fpP, com) => hmac(k, enc('stow/v1/hello', M_QR, fpP, com));
export const macP = (k, fpP, fpH, nh, np) => hmac(k, enc('stow/v1/macP', M_QR, fpP, fpH, nh, np));
export const macH = (k, fpH, fpP, np, nh) => hmac(k, enc('stow/v1/macH', M_QR, fpH, fpP, np, nh));
export const codeP = (k, fpP, fpH, nh, np) => code6(hmac(k, enc('stow/v1/code', M_QR, fpP, fpH, nh, np)));
export const confirm = (k, fpP, fpH, nh, np) => hmac(k, enc('stow/v1/confirm', M_QR, fpP, fpH, nh, np));
export const qrPayload = (fpH, s, ip, port) => `STOW1|${b64u(fpH)}|${b64u(s)}|${ip}:${port}`;
