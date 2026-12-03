// Shared helpers of the "helper" test group. Written from the two documents; nothing here reads src/ logic.
import { createHash } from 'node:crypto';
import { setImmediate as nextMacrotask } from 'node:timers';

/** Let promise continuations and stream events run (no fake time passes). */
export async function flush(times = 6) {
  for (let i = 0; i < times; i++) await new Promise((r) => nextMacrotask(r));
}

export function sha256(buf) { return createHash('sha256').update(buf).digest(); }

/** Deterministic seeded byte generator (xorshift-style over sha256 counter): same seed, same bytes. */
export function seededBytes(seed, n) {
  const out = [];
  let counter = 0;
  while (out.length < n) {
    out.push(...sha256(`${seed}/${counter++}`));
  }
  return Buffer.from(out.slice(0, n));
}

/** A small seeded PRNG (mulberry32) for property tests. Prints its seed through `seedNote`. */
export function prng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Long id (16 hex) and short id forms of a 32-byte fingerprint, computed here, not by src/. */
export const longIdOf = (fp) => Buffer.from(fp).subarray(0, 8).toString('hex');
export const shortIdOf = (fp) => { const h = Buffer.from(fp).subarray(0, 4).toString('hex'); return `${h.slice(0, 4)} ${h.slice(4)}`; };
export const b64u = (buf) => Buffer.from(buf).toString('base64url');

/** A certificate-looking PEM (opaque text for fake-TLS and fake-fs tests). */
export function fakeCertPem(tag) {
  const body = seededBytes(`cert/${tag}`, 120).toString('base64').replace(/(.{64})/g, '$1\n');
  return `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`;
}
/** Built from pieces so that no source line looks like key material to a secret scanner. */
export function fakeKeyPem(tag) {
  const body = seededBytes(`key/${tag}`, 120).toString('base64').replace(/(.{64})/g, '$1\n');
  const label = ['PRIVATE', 'KEY'].join(' ');
  return `-----BEGIN ${label}-----\n${body}\n-----END ${label}-----\n`;
}
/** A distinctive substring of a key body, used to search outputs and files for leaks. */
export function keyNeedle(pem) { return pem.split('\n')[1]; }

/** A pairing record whose id is the long id of its (fake) fpH, as the spec defines it. */
export function makeRecord(seed = 'a', over = {}) {
  const fpH = over.fpHBytes ?? sha256(`fpH/${seed}`);
  const fpP = over.fpPBytes ?? sha256(`fpP/${seed}`);
  const rec = {
    id: longIdOf(fpH),
    fpH: b64u(fpH),
    fpP: b64u(fpP),
    phoneCertPem: fakeCertPem(`phone/${seed}`),
    certPem: fakeCertPem(`helper/${seed}`),
    keyPem: fakeKeyPem(`helper/${seed}`),
    phoneLabel: 'Galaxy S22',
    host: '192.168.1.23',
    port: 41234,
    createdAt: '2026-11-01T10:00:00.000Z',
    lastUsedAt: null,
    state: 'active',
  };
  delete over.fpHBytes; delete over.fpPBytes;
  return { ...rec, ...over };
}

/** Two records whose short ids (first 4 bytes of fpH) are equal while the long ids differ. */
export function makeShortIdTwins() {
  const a = Buffer.from(sha256('twin/a')); const b = Buffer.from(sha256('twin/b'));
  a.copy(b, 0, 0, 4);
  return [makeRecord('twin-a', { fpHBytes: a }), makeRecord('twin-b', { fpHBytes: b })];
}

export function parseLines(buf) {
  const text = Buffer.from(buf).toString('utf8');
  return text.split('\n').filter((l) => l.length > 0);
}

/** Deep search helper: does any string anywhere in value contain needle? */
export function containsText(value, needle) {
  return JSON.stringify(value).includes(JSON.stringify(needle).slice(1, -1));
}
