// @ts-check
// Lines, frames and classification (api-link-v1 section 2.4). Same wire codes as the Dart package.
import { isUtf8 } from 'node:buffer';
import { b64u, unb64u } from './bytes.mjs';
import { C } from './constants.mjs';

/** @typedef {import('./bytes.mjs').Bytes} Bytes */

/** Refusal reasons (wire codes shared with Dart). */
export const RefusalReason = Object.freeze({
  tooLong: 'too_long',
  rawNul: 'raw_nul',
  rawCr: 'raw_cr',
  notUtf8: 'not_utf8',
  notObject: 'not_object',
  badJson: 'bad_json',
  tooDeep: 'too_deep',
  tooManyContainers: 'too_many_containers',
  duplicateKey: 'duplicate_key',
  bothJsonrpcAndT: 'jsonrpc_and_t',
  noType: 'no_type',
  unknownType: 'unknown_type',
  missingField: 'missing_field',
  badType: 'bad_type',
  badLength: 'bad_length',
  badValue: 'bad_value',
  badMethod: 'bad_method',
});
/** @typedef {typeof RefusalReason[keyof typeof RefusalReason]} RefusalReasonCode */

/** Bye reasons: the values are the wire strings. */
export const ByeReason = Object.freeze({
  removed: 'removed',
  busy: 'busy',
  version: 'version',
  helperTooOld: 'helper_too_old',
  shutdown: 'shutdown',
  notApproved: 'not_approved',
});
/** @typedef {typeof ByeReason[keyof typeof ByeReason]} ByeReasonCode */

/** @typedef {'view' | 'edit'} AccessLevel */
/** @typedef {'pairing' | 'session'} FramePhase */

/** Pairing phase frame types. */
export const PAIRING_FRAME_TYPES = Object.freeze(['hello', 'challenge', 'reveal', 'proof', 'allow', 'confirm', 'done']);
/** Session phase frame types. */
export const SESSION_FRAME_TYPES = Object.freeze(['open', 'ready', 'ping', 'pong', 'bye']);

/**
 * A control frame; byte fields are Buffers in objects and base64url strings on the wire.
 * @typedef {{ t: 'hello', v: number, m: string, com: Buffer, mac0: Buffer, name: string, port: number }
 *  | { t: 'challenge', v: number, nh: Buffer, name: string }
 *  | { t: 'reveal', np: Buffer, mac: Buffer }
 *  | { t: 'proof', mac: Buffer }
 *  | { t: 'allow', perm: AccessLevel }
 *  | { t: 'confirm', mac: Buffer }
 *  | { t: 'done' }
 *  | { t: 'open', v: number, helper: string, client: string }
 *  | { t: 'ready', v: number, app: string, minHelper: string }
 *  | { t: 'ping', n: number }
 *  | { t: 'pong', n: number }
 *  | { t: 'bye', reason: ByeReasonCode }} Frame
 */

/** @typedef {{ kind: 'mcp', json: Record<string, unknown> } | { kind: 'control', frame: Frame } | { kind: 'refused', reason: RefusalReasonCode }} LineClass */

/** Byte-level line splitter (S67; never `readline`). */
export class ByteLineSplitter {
  /** @type {Buffer[]} */ #parts = [];
  #pendingLength = 0;
  #overflowed = false;
  #dropped = 0;
  #maxLine;
  #stripCr;
  #resync;

  /**
   * `stripTrailingCr: true` removes ONE 0x0D immediately before 0x0A (helper stdin only, spec 2.1).
   * `resync: true` (helper stdin only, S52): an over-long line is dropped up to its 0x0A and later lines are delivered; `overflowed` is
   * then true only while such a line is being dropped, and `droppedLines` counts the lines dropped. Without `resync` an overflow is final.
   * @param {{ maxLine: number, stripTrailingCr?: boolean, resync?: boolean }} o
   */
  constructor(o) {
    this.#maxLine = o.maxLine;
    this.#stripCr = o.stripTrailingCr === true;
    this.#resync = o.resync === true;
  }

  /**
   * Complete lines without the 0x0A; keeps the partial rest.
   * @param {Bytes} chunk
   * @returns {Buffer[]}
   */
  add(chunk) {
    /** @type {Buffer[]} */
    const lines = [];
    if (this.#overflowed && !this.#resync) return lines;
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    // while the partial rest is only waiting for its LF, a CR may still be stripped from it, so it may be one byte longer
    const partialLimit = this.#maxLine + (this.#stripCr ? 1 : 0);
    let start = 0;
    while (start <= data.length) {
      const lf = data.indexOf(0x0a, start);
      if (this.#overflowed) { // resync: skip the rest of the over-long line
        if (lf < 0) return lines;
        this.#overflowed = false;
        start = lf + 1;
        continue;
      }
      if (lf < 0) {
        const rest = data.length - start;
        if (this.#pendingLength + rest > partialLimit) {
          this.#overflow();
          return lines;
        }
        if (rest > 0) {
          this.#parts.push(Buffer.from(data.subarray(start)));
          this.#pendingLength += rest;
        }
        return lines;
      }
      let line = this.#takeLine(data.subarray(start, lf));
      if (this.#stripCr && line.length > 0 && line[line.length - 1] === 0x0d) line = line.subarray(0, line.length - 1);
      start = lf + 1;
      if (line.length > this.#maxLine) {
        if (!this.#resync) {
          this.#overflowed = true;
          return lines;
        }
        this.#dropped++;
        continue;
      }
      lines.push(line);
    }
    return lines;
  }

  /** @param {Buffer} tail @returns {Buffer} */
  #takeLine(tail) {
    const line = this.#parts.length === 0 ? Buffer.from(tail) : Buffer.concat([...this.#parts, tail]);
    this.#parts = [];
    this.#pendingLength = 0;
    return line;
  }

  #overflow() {
    this.#parts = [];
    this.#pendingLength = 0;
    this.#overflowed = true;
    if (this.#resync) this.#dropped++;
  }

  /** Set when the partial rest or a line exceeds `maxLine`; after that `add` returns [] and drops input (complete lines that came before the over-long part in the same chunk are still returned). With `resync` see the constructor. @returns {boolean} */
  get overflowed() { return this.#overflowed; }

  /** @returns {number} */
  get pendingBytes() { return this.#pendingLength; }

  /** Number of over-long lines dropped in `resync` mode; 0 without it. @returns {number} */
  get droppedLines() { return this.#dropped; }
}

// ---------------------------------------------------------------------------------------------------------------------
// Scanner: RFC 8259 grammar of ONE object over the bytes of a line that is already known to be UTF-8. It keeps the spans of the
// top-level values, so frames are read from those spans and never from a whole-line parse (F5).

const WS = new Uint8Array(256);
for (const c of [0x20, 0x09, 0x0a, 0x0d]) WS[c] = 1;
const ESCAPABLE = new Set([0x22, 0x5c, 0x2f, 0x62, 0x66, 0x6e, 0x72, 0x74]); // " \ / b f n r t

/** @param {number} c */
const isDigit = (c) => c >= 0x30 && c <= 0x39;
/** @param {number} c */
const isHex = (c) => isDigit(c) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66);

/**
 * End index (after the closing quote) of the string that starts at `i`, or -1 when it is not a JSON string.
 * @param {Buffer} b @param {number} i
 */
function scanString(b, i) {
  let j = i + 1;
  const n = b.length;
  while (j < n) {
    const c = b[j];
    if (c === 0x22) return j + 1;
    if (c < 0x20) return -1;
    if (c !== 0x5c) { j++; continue; }
    const e = b[j + 1];
    if (ESCAPABLE.has(e)) { j += 2; continue; }
    if (e === 0x75 && isHex(b[j + 2]) && isHex(b[j + 3]) && isHex(b[j + 4]) && isHex(b[j + 5])) { j += 6; continue; }
    return -1;
  }
  return -1;
}

/**
 * End index of the number that starts at `i`, or -1.
 * @param {Buffer} b @param {number} i
 */
function scanNumber(b, i) {
  let j = i;
  if (b[j] === 0x2d) j++;
  if (b[j] === 0x30) j++;
  else if (b[j] >= 0x31 && b[j] <= 0x39) { while (isDigit(b[j])) j++; } else return -1;
  if (b[j] === 0x2e) {
    j++;
    if (!isDigit(b[j])) return -1;
    while (isDigit(b[j])) j++;
  }
  if (b[j] === 0x65 || b[j] === 0x45) {
    j++;
    if (b[j] === 0x2b || b[j] === 0x2d) j++;
    if (!isDigit(b[j])) return -1;
    while (isDigit(b[j])) j++;
  }
  return j;
}

const LITERALS = [Buffer.from('true'), Buffer.from('false'), Buffer.from('null')];

/** @typedef {{ start: number, end: number }} Span */
/** @typedef {{ ok: false } | { ok: true, maxDepth: number, containers: number, duplicate: boolean, top: Map<string, Span> }} Scan */

/**
 * @param {Buffer} b
 * @returns {Scan}
 */
function scan(b) {
  const n = b.length;
  let kinds = new Uint8Array(64); // 1 = object, 2 = array, one byte per open container
  let sp = 0;
  let i = 0;
  let maxDepth = 0;
  let containers = 0;
  let duplicate = false;
  /** @type {Map<string, Span>} */
  const top = new Map();
  let topKey = '';
  let valueStart = 0;
  /** @type {'value' | 'valueOrEnd' | 'keyOrEnd' | 'key' | 'colon' | 'next'} */
  let expect = 'value';

  /** @param {number} end */
  const completed = (end) => {
    if (sp === 1) {
      if (top.has(topKey)) duplicate = true;
      else top.set(topKey, { start: valueStart, end });
    }
    expect = 'next';
  };
  /** @param {number} kind */
  const open = (kind) => {
    if (sp === kinds.length) { const grown = new Uint8Array(kinds.length * 2); grown.set(kinds); kinds = grown; }
    kinds[sp++] = kind;
    containers++;
    if (sp > maxDepth) maxDepth = sp;
  };

  for (;;) {
    while (i < n && WS[b[i]] === 1) i++;
    if (i >= n) return { ok: false };
    const c = b[i];
    if (expect === 'value' || expect === 'valueOrEnd') {
      if (expect === 'valueOrEnd' && c === 0x5d) { // empty array
        i++; sp--;
        if (sp === 0) break;
        completed(i);
        continue;
      }
      if (sp === 1) valueStart = i;
      if (c === 0x7b) { i++; open(1); expect = 'keyOrEnd'; continue; }
      if (c === 0x5b) { i++; open(2); expect = 'valueOrEnd'; continue; }
      let end = -1;
      if (c === 0x22) end = scanString(b, i);
      else if (c === 0x2d || isDigit(c)) end = scanNumber(b, i);
      else {
        for (const lit of LITERALS) {
          if (c === lit[0] && b.length - i >= lit.length && b.subarray(i, i + lit.length).every((x, k) => x === lit[k])) { end = i + lit.length; break; }
        }
      }
      if (end < 0) return { ok: false };
      i = end;
      completed(end);
      continue;
    }
    if (expect === 'keyOrEnd' || expect === 'key') {
      if (expect === 'keyOrEnd' && c === 0x7d) { // empty object
        i++; sp--;
        if (sp === 0) break;
        completed(i);
        continue;
      }
      if (c !== 0x22) return { ok: false };
      const end = scanString(b, i);
      if (end < 0) return { ok: false };
      if (sp === 1) topKey = decodeString(b, i, end);
      i = end;
      expect = 'colon';
      continue;
    }
    if (expect === 'colon') {
      if (c !== 0x3a) return { ok: false };
      i++;
      expect = 'value';
      continue;
    }
    // expect === 'next': after a value, a comma or the closing bracket of the enclosing container
    const object = kinds[sp - 1] === 1;
    if (c === 0x2c) { i++; expect = object ? 'key' : 'value'; continue; }
    if (c !== (object ? 0x7d : 0x5d)) return { ok: false };
    i++; sp--;
    if (sp === 0) break;
    completed(i);
  }
  if (i !== n) return { ok: false }; // nothing may follow the closing brace, not even whitespace
  return { ok: true, maxDepth, containers, duplicate, top };
}

/**
 * The decoded text of the JSON string token b[start, end).
 * @param {Buffer} b @param {number} start @param {number} end
 */
function decodeString(b, start, end) {
  const raw = b.toString('utf8', start, end);
  return raw.includes('\\') ? JSON.parse(raw) : raw.slice(1, -1);
}

// ---------------------------------------------------------------------------------------------------------------------
// Frame schemas: one table for reading and writing, so the two cannot drift apart.

const STRING_MAX_BYTES = 4096;
const MAX_ESCAPED_STRING = 6 * STRING_MAX_BYTES + 2;
const SAFE_MAX = BigInt(Number.MAX_SAFE_INTEGER);
const BYE_REASONS = new Set(Object.values(ByeReason));

/**
 * @typedef {{ name: string, kind: 'version' | 'method' | 'bytes' | 'string' | 'port' | 'counter' | 'perm' | 'reason', length?: number }} FieldSpec
 */
/** @type {Readonly<Record<string, readonly FieldSpec[]>>} */
const SCHEMAS = Object.freeze({
  hello: [
    { name: 'v', kind: 'version' }, { name: 'm', kind: 'method' }, { name: 'com', kind: 'bytes', length: 32 },
    { name: 'mac0', kind: 'bytes', length: 32 }, { name: 'name', kind: 'string' }, { name: 'port', kind: 'port' },
  ],
  challenge: [{ name: 'v', kind: 'version' }, { name: 'nh', kind: 'bytes', length: 16 }, { name: 'name', kind: 'string' }],
  reveal: [{ name: 'np', kind: 'bytes', length: 16 }, { name: 'mac', kind: 'bytes', length: 32 }],
  proof: [{ name: 'mac', kind: 'bytes', length: 32 }],
  allow: [{ name: 'perm', kind: 'perm' }],
  confirm: [{ name: 'mac', kind: 'bytes', length: 32 }],
  done: [],
  open: [{ name: 'v', kind: 'version' }, { name: 'helper', kind: 'string' }, { name: 'client', kind: 'string' }],
  ready: [{ name: 'v', kind: 'version' }, { name: 'app', kind: 'string' }, { name: 'minHelper', kind: 'string' }],
  ping: [{ name: 'n', kind: 'counter' }],
  pong: [{ name: 'n', kind: 'counter' }],
  bye: [{ name: 'reason', kind: 'reason' }],
});

/** @param {RefusalReasonCode} reason @returns {never} */
function refuse(reason) {
  throw new Refusal(reason);
}

class Refusal extends Error {
  /** @param {RefusalReasonCode} reason */
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

/**
 * Reads one field from the token span of a top-level value.
 * @param {Buffer} b @param {Span | undefined} span @param {FieldSpec} spec
 * @returns {unknown}
 */
function readField(b, span, spec) {
  if (span === undefined) return refuse(RefusalReason.missingField);
  const first = b[span.start];
  const isString = first === 0x22;
  const isNumber = first === 0x2d || isDigit(first);
  switch (spec.kind) {
    case 'version':
    case 'port':
    case 'counter': {
      if (!isNumber) return refuse(RefusalReason.badType);
      const token = b.toString('latin1', span.start, span.end);
      if (/[.eE]/.test(token)) return refuse(RefusalReason.badType);
      const value = BigInt(token);
      const magnitude = value < 0n ? -value : value;
      if (magnitude > SAFE_MAX) return refuse(RefusalReason.badValue);
      if (spec.kind === 'counter' && value < 0n) return refuse(RefusalReason.badValue);
      if (spec.kind === 'port' && (value < BigInt(C.portMin) || value > BigInt(C.portMax))) return refuse(RefusalReason.badValue);
      return Number(value);
    }
    case 'method': {
      if (!isString) return refuse(RefusalReason.badType);
      if (decodeString(b, span.start, span.end) !== C.methodQrWire) return refuse(RefusalReason.badMethod);
      return C.methodQrWire;
    }
    case 'string': {
      if (!isString) return refuse(RefusalReason.badType);
      if (span.end - span.start > MAX_ESCAPED_STRING) return refuse(RefusalReason.badLength);
      const text = decodeString(b, span.start, span.end);
      if (Buffer.byteLength(text) > STRING_MAX_BYTES) return refuse(RefusalReason.badLength);
      return text;
    }
    case 'bytes': {
      if (!isString) return refuse(RefusalReason.badType);
      if (span.end - span.start > MAX_ESCAPED_STRING) return refuse(RefusalReason.badLength);
      let bytes;
      try {
        bytes = unb64u(decodeString(b, span.start, span.end));
      } catch {
        return refuse(RefusalReason.badValue);
      }
      if (bytes.length !== spec.length) return refuse(RefusalReason.badLength);
      return bytes;
    }
    case 'perm': {
      if (!isString) return refuse(RefusalReason.badType);
      if (span.end - span.start > MAX_ESCAPED_STRING) return refuse(RefusalReason.badValue);
      const text = decodeString(b, span.start, span.end);
      return text === 'view' || text === 'edit' ? text : refuse(RefusalReason.badValue);
    }
    case 'reason': {
      if (!isString) return refuse(RefusalReason.badType);
      if (span.end - span.start > MAX_ESCAPED_STRING) return refuse(RefusalReason.badValue);
      const text = decodeString(b, span.start, span.end);
      return BYE_REASONS.has(/** @type {ByeReasonCode} */ (text)) ? text : refuse(RefusalReason.badValue);
    }
    default:
      return refuse(RefusalReason.badType);
  }
}

/**
 * Checks in the order of api-link-v1 section 2.4; the first failure wins.
 * @param {Bytes} line bytes without the 0x0A
 * @param {{ phase: FramePhase }} o
 * @returns {LineClass}
 */
export function classifyLine(line, o) {
  const b = Buffer.isBuffer(line) ? line : Buffer.from(line.buffer, line.byteOffset, line.byteLength);
  /** @param {RefusalReasonCode} reason @returns {LineClass} */
  const refused = (reason) => ({ kind: 'refused', reason });
  const cap = o.phase === 'pairing' ? C.preHelloMaxBytes : C.maxLine;
  if (b.length > cap) return refused(RefusalReason.tooLong);
  if (b.includes(0x00)) return refused(RefusalReason.rawNul);
  if (b.includes(0x0d)) return refused(RefusalReason.rawCr);
  if (!isUtf8(b)) return refused(RefusalReason.notUtf8);
  if (b[0] !== 0x7b) return refused(RefusalReason.notObject);

  const scanned = scan(b);
  if (!scanned.ok) return refused(RefusalReason.badJson);
  if (scanned.maxDepth > C.jsonMaxDepth) return refused(RefusalReason.tooDeep);
  if (scanned.containers > C.jsonMaxContainers) return refused(RefusalReason.tooManyContainers);
  if (scanned.duplicate) return refused(RefusalReason.duplicateKey);

  const { top } = scanned;
  const typeSpan = top.get('t');
  if (top.has('jsonrpc')) {
    if (typeSpan !== undefined) return refused(RefusalReason.bothJsonrpcAndT);
    if (o.phase === 'pairing') return refused(RefusalReason.unknownType);
    const parsed = JSON.parse(b.toString('utf8'));
    const json = Object.assign(Object.create(null), parsed);
    return { kind: 'mcp', json };
  }
  if (typeSpan === undefined) return refused(RefusalReason.noType);
  const allowed = o.phase === 'pairing' ? PAIRING_FRAME_TYPES : SESSION_FRAME_TYPES;
  if (b[typeSpan.start] !== 0x22 || typeSpan.end - typeSpan.start > 32) return refused(RefusalReason.unknownType);
  const t = decodeString(b, typeSpan.start, typeSpan.end);
  if (!allowed.includes(t)) return refused(RefusalReason.unknownType);

  /** @type {Record<string, unknown>} */
  const frame = { t };
  try {
    for (const spec of SCHEMAS[t]) frame[spec.name] = readField(b, top.get(spec.name), spec);
  } catch (error) {
    if (error instanceof Refusal) return refused(error.reason);
    throw error;
  }
  return { kind: 'control', frame: /** @type {Frame} */ (frame) };
}

/**
 * Compact JSON, "t" first, byte fields base64url, ends with 0x0A. Throws for a frame it cannot write.
 * @param {Frame} frame
 * @returns {Buffer}
 */
export function encodeFrame(frame) {
  const t = /** @type {{ t: unknown }} */ (frame).t;
  const schema = typeof t === 'string' && Object.hasOwn(SCHEMAS, t) ? SCHEMAS[t] : undefined;
  if (schema === undefined) throw new TypeError('unknown frame type');
  const source = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (frame));
  /** @type {Record<string, unknown>} */
  const wire = { t };
  for (const spec of schema) {
    const value = source[spec.name];
    if (spec.kind === 'bytes') {
      if (!(value instanceof Uint8Array) || value.length !== spec.length) throw new TypeError(`bad field ${spec.name}`);
      wire[spec.name] = b64u(value);
    } else if (spec.kind === 'string' || spec.kind === 'method') {
      if (typeof value !== 'string' || Buffer.byteLength(value) > STRING_MAX_BYTES) throw new TypeError(`bad field ${spec.name}`);
      wire[spec.name] = value;
    } else if (spec.kind === 'perm') {
      if (value !== 'view' && value !== 'edit') throw new TypeError(`bad field ${spec.name}`);
      wire[spec.name] = value;
    } else if (spec.kind === 'reason') {
      if (typeof value !== 'string' || !BYE_REASONS.has(/** @type {ByeReasonCode} */ (value))) throw new TypeError(`bad field ${spec.name}`);
      wire[spec.name] = value;
    } else {
      const min = spec.kind === 'port' ? C.portMin : spec.kind === 'counter' ? 0 : Number.MIN_SAFE_INTEGER;
      const max = spec.kind === 'port' ? C.portMax : Number.MAX_SAFE_INTEGER;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new TypeError(`bad field ${spec.name}`);
      wire[spec.name] = value;
    }
  }
  return Buffer.from(`${JSON.stringify(wire)}\n`, 'utf8');
}
