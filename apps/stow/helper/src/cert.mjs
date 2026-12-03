// @ts-check
// Certificate generation (api-link-v1 section 2.2, spec 2.2). The DER writer is private to this file.
import crypto from 'node:crypto';
import { fingerprint } from './link_crypto.mjs';

/**
 * @typedef {Object} GeneratedIdentity
 * @property {Buffer} certDer
 * @property {string} certPem
 * @property {string} keyPem    PKCS#8 "PRIVATE KEY"
 * @property {Buffer} fp        SHA-256 of certDer
 * @property {string} commonName
 */

const P256_N = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');

// ecdsa-with-SHA256 with the parameters field absent (RFC 5758 section 3.2)
const SIG_ALG = Buffer.from('300a06082a8648ce3d040302', 'hex');
// SubjectPublicKeyInfo header for an uncompressed P-256 key (id-ecPublicKey, prime256v1, BIT STRING of 66 bytes)
const SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex');

const OID_CN = '2.5.4.3';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';
const OID_EKU = '2.5.29.37';
const OID_SAN = '2.5.29.17';
const OID_SERVER_AUTH = '1.3.6.1.5.5.7.3.1';
const OID_CLIENT_AUTH = '1.3.6.1.5.5.7.3.2';

const TAG = Object.freeze({
  integer: 0x02, bitString: 0x03, octetString: 0x04, oid: 0x06, utf8: 0x0c, utcTime: 0x17, generalizedTime: 0x18,
  boolean: 0x01, sequence: 0x30, set: 0x31, ctx0: 0xa0, ctx3: 0xa3, dnsName: 0x82,
});

/** @param {number} n @returns {Buffer} */
function lengthBytes(n) {
  if (n < 0x80) return Buffer.from([n]);
  if (n < 0x100) return Buffer.from([0x81, n]);
  return Buffer.from([0x82, n >> 8, n & 0xff]);
}

/** @param {number} tag @param {...Buffer} parts @returns {Buffer} */
function tlv(tag, ...parts) {
  const value = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), lengthBytes(value.length), value]);
}

/** @param {string} dotted @returns {Buffer} */
function oid(dotted) {
  const arcs = dotted.split('.').map(Number);
  const out = [arcs[0] * 40 + arcs[1]];
  for (const arc of arcs.slice(2)) {
    const group = [arc & 0x7f];
    for (let rest = arc >> 7; rest > 0; rest >>= 7) group.unshift((rest & 0x7f) | 0x80);
    out.push(...group);
  }
  return tlv(TAG.oid, Buffer.from(out));
}

/** @param {Buffer} der @param {string} label @returns {string} */
function pem(der, label) {
  const body = der.toString('base64').replace(/(.{64})(?=.)/g, '$1\n');
  return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
}

/**
 * d = (seed as a big-endian integer mod (n - 1)) + 1, so even constant 0x00 or 0xFF seeds give a valid key (F12).
 * @param {Uint8Array} seed
 */
function keyFromSeed(seed) {
  const d = (BigInt('0x' + Buffer.from(seed).toString('hex')) % (P256_N - 1n)) + 1n;
  const scalar = Buffer.from(d.toString(16).padStart(64, '0'), 'hex');
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.setPrivateKey(scalar);
  const pub = ecdh.getPublicKey();
  const jwk = {
    kty: 'EC', crv: 'P-256', d: scalar.toString('base64url'),
    x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url'),
  };
  return { pub, key: crypto.createPrivateKey({ key: jwk, format: 'jwk' }) };
}

/**
 * Random consumption, in this order: `randomBytes(32)` key seed, `randomBytes(16)` serial, `randomBytes(8)` CN.
 * @param {{ randomBytes: (n: number) => Uint8Array }} o
 * @returns {GeneratedIdentity}
 */
export function generateIdentity(o) {
  const { pub, key } = keyFromSeed(o.randomBytes(32));
  // first serial byte forced into 0x01..0x7F: a 0x00 first byte would be a non-minimal INTEGER that parsers refuse (M22)
  const serial = Buffer.from(o.randomBytes(16));
  serial[0] = 1 + (serial[0] % 127);
  const commonName = Buffer.from(o.randomBytes(8)).toString('hex');

  const name = tlv(TAG.sequence, tlv(TAG.set, tlv(TAG.sequence, oid(OID_CN), tlv(TAG.utf8, Buffer.from(commonName)))));
  const validity = tlv(TAG.sequence,
    tlv(TAG.utcTime, Buffer.from('000101000000Z')),
    tlv(TAG.generalizedTime, Buffer.from('99991231235959Z')));
  const extensions = tlv(TAG.sequence,
    tlv(TAG.sequence, oid(OID_BASIC_CONSTRAINTS), tlv(TAG.boolean, Buffer.from([0xff])), tlv(TAG.octetString, tlv(TAG.sequence))),
    tlv(TAG.sequence, oid(OID_EKU), tlv(TAG.octetString, tlv(TAG.sequence, oid(OID_SERVER_AUTH), oid(OID_CLIENT_AUTH)))),
    tlv(TAG.sequence, oid(OID_SAN), tlv(TAG.octetString, tlv(TAG.sequence, tlv(TAG.dnsName, Buffer.from(`${commonName}.local`))))));
  const tbs = tlv(TAG.sequence,
    tlv(TAG.ctx0, tlv(TAG.integer, Buffer.from([2]))),
    tlv(TAG.integer, serial),
    SIG_ALG, name, validity, name,
    Buffer.concat([SPKI_PREFIX, pub]),
    tlv(TAG.ctx3, extensions));
  const signature = crypto.sign('sha256', tbs, { key, dsaEncoding: 'der' });
  const certDer = tlv(TAG.sequence, tbs, SIG_ALG, tlv(TAG.bitString, Buffer.from([0]), signature));

  return {
    certDer,
    certPem: pem(certDer, 'CERTIFICATE'),
    keyPem: /** @type {string} */ (key.export({ type: 'pkcs8', format: 'pem' })),
    fp: fingerprint(certDer),
    commonName,
  };
}
