// @ts-check
// Bytes and hashing helpers (api-link-v1 section 2.1). `ctEquals` is the only place that compares secrets.
import crypto from 'node:crypto';
import { StowError } from './errors.mjs';

/** @typedef {Uint8Array | Buffer} Bytes */

const FIELD_MAX = 65535;
const B64U_RE = /^[A-Za-z0-9_-]*$/;
const HEX_RE = /^(?:[0-9a-f]{2})*$/i;

/**
 * Each field is a string (UTF-8) or bytes; 2-byte big-endian length each; `enc([])` is empty.
 * Throws RangeError for a field over 65535 bytes (no output).
 * @param {(string | Bytes)[]} fields
 * @returns {Buffer}
 */
export function enc(fields) {
  const parts = [];
  for (const field of fields) {
    const bytes = typeof field === 'string' ? Buffer.from(field, 'utf8') : field;
    if (bytes.length > FIELD_MAX) throw new RangeError('enc field longer than 65535 bytes');
    const head = Buffer.alloc(2);
    head.writeUInt16BE(bytes.length);
    parts.push(head, bytes);
  }
  return Buffer.concat(parts);
}

/**
 * base64url, no padding.
 * @param {Bytes} bytes
 * @returns {string}
 */
export function b64u(bytes) {
  return Buffer.from(bytes).toString('base64url');
}

/**
 * Throws StowError('bad_base64url') on padding, `+` `/`, other characters or non-canonical trailing bits.
 * @param {string} s
 * @returns {Buffer}
 */
export function unb64u(s) {
  if (typeof s !== 'string' || !B64U_RE.test(s) || s.length % 4 === 1) throw new StowError('bad_base64url');
  const bytes = Buffer.from(s, 'base64url');
  // the canonical text of the decoded bytes must be the input: this refuses nonzero trailing bits
  if (bytes.toString('base64url') !== s) throw new StowError('bad_base64url');
  return bytes;
}

/**
 * Lower-case hex.
 * @param {Bytes} bytes
 * @returns {string}
 */
export function hexOf(bytes) {
  return Buffer.from(bytes).toString('hex');
}

/**
 * Throws on odd length or non-hex.
 * @param {string} hex
 * @returns {Buffer}
 */
export function fromHex(hex) {
  if (typeof hex !== 'string' || !HEX_RE.test(hex)) throw new TypeError('not a hex string');
  return Buffer.from(hex, 'hex');
}

/**
 * Constant-time compare: length check first, then `timingSafeEqual`.
 * @param {Bytes} a
 * @param {Bytes} b
 * @returns {boolean}
 */
export function ctEquals(a, b) {
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * @param {Bytes} data
 * @returns {Buffer}
 */
export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest();
}

/**
 * @param {Bytes} key
 * @param {Bytes} data
 * @returns {Buffer}
 */
export function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

/**
 * @param {{ ikm: Bytes, salt: Bytes, info: Bytes, length: number }} o
 * @returns {Buffer}
 */
export function hkdfSha256(o) {
  return Buffer.from(crypto.hkdfSync('sha256', o.ikm, o.salt, o.info, o.length));
}

/**
 * `ctEquals(sha256(certDer), pin32)`; false if the pin is not 32 bytes (S6).
 * @param {Bytes} certDer
 * @param {Bytes} pin32
 * @returns {boolean}
 */
export function pinMatches(certDer, pin32) {
  return ctEquals(sha256(certDer), pin32);
}
