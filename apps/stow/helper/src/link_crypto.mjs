// @ts-check
// Link crypto functions (api-link-v1 section 2.1, spec Appendix B). Same names and
// argument orders as the Dart `LinkCrypto`. Fingerprints and MACs are 32 bytes,
// `secret` and nonces 16 bytes; the key `k` and the commitment `com` are 32 bytes too (P38); any other length throws RangeError and returns no output.
import { enc, hkdfSha256, hmacSha256, sha256 } from './bytes.mjs';

/** @typedef {import('./bytes.mjs').Bytes} Bytes */

export const METHOD_QR = 0x01;

const M = Buffer.from([METHOD_QR]);

/**
 * @param {Bytes} value
 * @param {number} length
 * @param {string} name
 */
function need(value, length, name) {
  if (!(value instanceof Uint8Array) || value.length !== length) throw new RangeError(`${name} must be ${length} bytes`);
}

/** sha256 of the certificate DER, 32 bytes. @param {Bytes} certDer @returns {Buffer} */
export function fingerprint(certDer) {
  return sha256(certDer);
}

/** "3f9a c012". @param {Bytes} fp @returns {string} */
export function shortId(fp) {
  need(fp, 32, 'fp');
  const hex = Buffer.from(fp.subarray(0, 4)).toString('hex');
  return `${hex.slice(0, 4)} ${hex.slice(4)}`;
}

/** 16 hex. @param {Bytes} fp @returns {string} */
export function longId(fp) {
  need(fp, 32, 'fp');
  return Buffer.from(fp.subarray(0, 8)).toString('hex');
}

/** `SHA256(enc("stow/v1/commit", m, np))`. @param {Bytes} np @returns {Buffer} */
export function commit(np) {
  need(np, 16, 'np');
  return sha256(enc(['stow/v1/commit', M, np]));
}

/** @param {Bytes} secret @param {Bytes} fpH @returns {Buffer} */
export function deriveK(secret, fpH) {
  need(secret, 16, 'secret');
  need(fpH, 32, 'fpH');
  return hkdfSha256({ ikm: secret, salt: fpH, info: enc(['stow/v1/pair', M]), length: 32 });
}

/** @param {Bytes} k @param {Bytes} fpP @param {Bytes} com @returns {Buffer} */
export function mac0(k, fpP, com) {
  need(k, 32, 'k');
  need(fpP, 32, 'fpP');
  need(com, 32, 'com');
  return hmacSha256(k, enc(['stow/v1/hello', M, fpP, com]));
}

/** @param {Bytes} k @param {Bytes} fpP @param {Bytes} fpH @param {Bytes} nh @param {Bytes} np @returns {Buffer} */
export function macP(k, fpP, fpH, nh, np) {
  need(k, 32, 'k');
  need(fpP, 32, 'fpP');
  need(fpH, 32, 'fpH');
  need(nh, 16, 'nh');
  need(np, 16, 'np');
  return hmacSha256(k, enc(['stow/v1/macP', M, fpP, fpH, nh, np]));
}

/** Note the argument order: it is the field order of the MAC input. @param {Bytes} k @param {Bytes} fpH @param {Bytes} fpP @param {Bytes} np @param {Bytes} nh @returns {Buffer} */
export function macH(k, fpH, fpP, np, nh) {
  need(k, 32, 'k');
  need(fpH, 32, 'fpH');
  need(fpP, 32, 'fpP');
  need(np, 16, 'np');
  need(nh, 16, 'nh');
  return hmacSha256(k, enc(['stow/v1/macH', M, fpH, fpP, np, nh]));
}

/** 6 digits, leading zeros kept. @param {Bytes} k @param {Bytes} fpP @param {Bytes} fpH @param {Bytes} nh @param {Bytes} np @returns {string} */
export function codeP(k, fpP, fpH, nh, np) {
  need(k, 32, 'k');
  need(fpP, 32, 'fpP');
  need(fpH, 32, 'fpH');
  need(nh, 16, 'nh');
  need(np, 16, 'np');
  const mac = hmacSha256(k, enc(['stow/v1/code', M, fpP, fpH, nh, np]));
  return String(mac.readUIntBE(0, 6) % 1000000).padStart(6, '0');
}

/** @param {Bytes} k @param {Bytes} fpP @param {Bytes} fpH @param {Bytes} nh @param {Bytes} np @returns {Buffer} */
export function confirm(k, fpP, fpH, nh, np) {
  need(k, 32, 'k');
  need(fpP, 32, 'fpP');
  need(fpH, 32, 'fpH');
  need(nh, 16, 'nh');
  need(np, 16, 'np');
  return hmacSha256(k, enc(['stow/v1/confirm', M, fpP, fpH, nh, np]));
}
