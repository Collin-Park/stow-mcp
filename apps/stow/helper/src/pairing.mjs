// @ts-check
// Helper pairing state machine (api-link-v1 section 7.1, spec 2.4 and 2.8). Pure: no socket, clock, file,
// terminal or random inside; the shell (connect.mjs) feeds events and performs effects.
import { b64u, ctEquals } from './bytes.mjs';
import { C } from './constants.mjs';
import { codeP, commit, confirm, deriveK, fingerprint, longId, mac0, macH, macP, shortId } from './link_crypto.mjs';
import { qrPayloadText } from './qr.mjs';
import { sanitizeLabel } from './sanitize.mjs';
import { isoTimestamp } from './time.mjs';

/** @typedef {import('./frames.mjs').Frame} Frame */
/** @typedef {import('./store.mjs').PairingFile} PairingFile */

/** @typedef {'LISTENING' | 'WAIT_HUMAN' | 'PENDING' | 'PAIRED' | 'TESTED' | 'UNTESTED' | 'FAILED' | 'REVERSE_DIAL' | 'REVERSE_CHALLENGED'} HelperState */

/**
 * Events the shell feeds in.
 * @typedef {{ type: 'tcp_accept', conn: number, address: string }
 *  | { type: 'tcp_dialed', conn: number, address: string }
 *  | { type: 'tls_up', conn: number, via: 'listen' | 'dial', peerCertDer: Uint8Array | null, alpn: string | false, address: string, port: number }
 *  | { type: 'start' }
 *  | { type: 'frame', conn: number, frame: Frame }
 *  | { type: 'bad_line', conn: number, reason: string }
 *  | { type: 'closed', conn: number }
 *  | { type: 'timer', id: string }
 *  | { type: 'code', text: string }
 *  | { type: 'key_p' }
 *  | { type: 'cancel' }
 *  | { type: 'reverse_failed', reason: 'refused' | 'timeout' | 'tls' | 'closed' }
 *  | { type: 'store_done', ok: boolean }
 *  | { type: 'link_test', ok: boolean, cause?: string }} HelperEvent
 */

/**
 * Effects the shell performs.
 * @typedef {{ type: 'send', conn: number, frame: Frame }
 *  | { type: 'close', conn: number }
 *  | { type: 'close_listener' }
 *  | { type: 'dial', host: string, port: number }
 *  | { type: 'timer_start', id: string, ms: number }
 *  | { type: 'timer_cancel', id: string }
 *  | { type: 'print', id: string, params: Record<string, string | number> }
 *  | { type: 'write_store', record: PairingFile }
 *  | { type: 'link_test', record: PairingFile }
 *  | { type: 'drop_secrets' }
 *  | { type: 'finish', outcome: 'paired_tested' | 'paired_untested' | 'failed', reason?: string }} HelperEffect
 */

/** @typedef {{ state: HelperState, secretLive: boolean, conns: { conn: number, sub: 'PEER' | 'CHALLENGED' | 'DIALED' }[], wrongCodes: number, attemptsLeft: number, codeOk: boolean, allowSeen: boolean }} PairingSnapshot */

/**
 * Timer ids: `tls5:<conn>` (5 s), `hello5:<conn>` (5 s), `reveal2:<conn>` (2 s), `listen180`, `offer20`, `human300` (300 s, P35), `pending20` (20 s, P38), `dial20`.
 * `tcp_dialed` (reverse pairing) creates the DIALED sub-state and starts `tls5:<conn>`; a slot is released by the timer
 * events and `closed(conn)` (the raw close), never by a TLS result (M37).
 */
export const TIMER_IDS = Object.freeze({ listen: 'listen180', offer: 'offer20', human: 'human300', pending: 'pending20', reverseDial: 'dial20' });

const TERMINAL = new Set(['FAILED', 'TESTED', 'UNTESTED']);
const CONN_TIMER_RE = /^(tls5|hello5|reveal2):(\d+)$/;
const CODE_RE = /^[0-9]{6}$/;

/**
 * One socket of the pairing, from TCP accept (or TCP dial) until it is closed.
 * @typedef {Object} Conn
 * @property {number} id
 * @property {'PEER' | 'CHALLENGED' | 'DIALED'} sub
 * @property {number} seq             arrival order, for the eviction rule
 * @property {string} address         TCP peer address as the pool counts it
 * @property {string} tlsAddress      TCP peer address as the TLS event reported it (the record's host)
 * @property {Buffer | null} certDer  the peer certificate as the TLS socket showed it; null until TLS is up
 * @property {Buffer | null} com      commitment from the verified hello
 * @property {Buffer | null} nh       helper nonce of the challenge
 * @property {string} name            sanitized phone label from the verified hello
 * @property {number} port            phone listener port from the verified hello
 */

/**
 * The phone that revealed correctly; everything the human steps and the record need.
 * @typedef {Object} Verified
 * @property {number} conn
 * @property {Buffer} fpP
 * @property {Buffer} certDer
 * @property {Buffer} nh
 * @property {Buffer} np
 * @property {string} name
 * @property {number} port
 * @property {string} address
 */

/** @param {unknown} value @param {number} length @returns {value is Buffer} */
const isBytes = (value, length) => Buffer.isBuffer(value) && value.length === length;

/** @param {Buffer} der @returns {string} */
function certificatePem(der) {
  const body = der.toString('base64').replace(/(.{64})(?=.)/g, '$1\n');
  return `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`;
}

export class HelperPairing {
  #randomBytes;
  #identity;
  #now;
  #hostLabel;
  #secret;
  #fpH;
  /** @type {Buffer | null} */ #k;
  /** @type {HelperState} */ #state = 'LISTENING';
  #started = false;
  #secretLive = true;
  #helloVerified = false;
  #seq = 0;
  /** @type {Map<number, Conn>} */ #conns = new Map();
  /** @type {Set<string>} */ #timers = new Set();
  /** @type {Verified | null} */ #verified = null;
  /** @type {string | null} */ #code = null;
  #codeOk = false;
  #allowSeen = false;
  /** @type {Set<string>} */ #wrong = new Set();
  /** @type {PairingFile | null} */ #record = null;
  #linkTestStarted = false;

  /**
   * `secret` is drawn from `randomBytes(16)` when absent. `fpH` = SHA-256 of `identity.certDer`.
   * @param {{ randomBytes: (n: number) => Uint8Array, identity: { certDer: Uint8Array, certPem: string, keyPem: string }, secret?: Uint8Array, hostLabel: string, now: () => number }} o
   */
  constructor(o) {
    this.#randomBytes = o.randomBytes;
    this.#identity = o.identity;
    this.#now = o.now;
    this.#hostLabel = sanitizeLabel(o.hostLabel);
    this.#secret = Buffer.from(o.secret ?? o.randomBytes(16));
    this.#fpH = fingerprint(o.identity.certDer);
    this.#k = deriveK(this.#secret, this.#fpH);
  }

  /** @returns {HelperState} */
  get state() { return this.#state; }

  /** For `renderQr` only; `s` is never exposed otherwise (S110). @param {string} ip @param {number} port @returns {string} */
  qrPayload(ip, port) {
    return qrPayloadText(this.#fpH, this.#secret, ip, port);
  }

  /** @returns {PairingSnapshot} */
  snapshot() {
    return {
      state: this.#state,
      secretLive: this.#secretLive,
      conns: [...this.#conns.values()].map((c) => ({ conn: c.id, sub: c.sub })),
      wrongCodes: this.#wrong.size,
      attemptsLeft: C.maxWrongCodes - this.#wrong.size,
      codeOk: this.#codeOk,
      allowSeen: this.#allowSeen,
    };
  }

  /**
   * Never throws; unknown or out-of-state events return [] or take the failure transition of the table.
   * @param {HelperEvent} event
   * @returns {HelperEffect[]}
   */
  handle(event) {
    /** @type {HelperEffect[]} */
    const fx = [];
    if (event.type === 'timer') this.#timers.delete(event.id);
    if (!this.#started) {
      if (event.type === 'start') this.#start(fx);
      return fx;
    }
    if (TERMINAL.has(this.#state)) {
      if (event.type === 'tcp_accept' || event.type === 'tcp_dialed') fx.push({ type: 'close', conn: event.conn });
      return fx;
    }
    switch (event.type) {
      case 'tcp_accept': this.#onAccept(event, fx); break;
      case 'tcp_dialed': this.#onDialed(event, fx); break;
      case 'tls_up': this.#onTlsUp(event, fx); break;
      case 'frame': this.#onFrame(event.conn, event.frame, fx); break;
      case 'bad_line': this.#onBadLine(event.conn, fx); break;
      case 'closed': this.#onClosed(event.conn, fx); break;
      case 'timer': this.#onTimer(event.id, fx); break;
      case 'code': this.#onCode(event.text, fx); break;
      case 'key_p': this.#onKeyP(fx); break;
      case 'cancel': this.#onCancel(fx); break;
      case 'reverse_failed': this.#onReverseFailed(fx); break;
      case 'store_done': this.#onStoreDone(event.ok, fx); break;
      case 'link_test': this.#onLinkTest(event, fx); break;
      default: break;
    }
    return fx;
  }

  // ------------------------------------------------------------------------------------------------ timers

  /** @param {HelperEffect[]} fx @param {string} id @param {number} ms */
  #startTimer(fx, id, ms) {
    this.#timers.add(id);
    fx.push({ type: 'timer_start', id, ms });
  }

  /** @param {HelperEffect[]} fx @param {string} id */
  #cancelTimer(fx, id) {
    if (!this.#timers.delete(id)) return;
    fx.push({ type: 'timer_cancel', id });
  }

  // ------------------------------------------------------------------------------------------------ connections

  /** Close one socket and release its slot and its timers at once (M37: no wait for a TLS result). @param {HelperEffect[]} fx @param {number} id */
  #closeConn(fx, id) {
    this.#dropConn(fx, id);
    fx.push({ type: 'close', conn: id });
  }

  /** @param {HelperEffect[]} fx @param {number} id */
  #dropConn(fx, id) {
    if (!this.#conns.delete(id)) return;
    for (const timer of ['tls5', 'hello5', 'reveal2']) this.#cancelTimer(fx, `${timer}:${id}`);
  }

  /** @param {HelperEffect[]} fx @param {number | null} [except] */
  #closeAllConns(fx, except = null) {
    for (const id of [...this.#conns.keys()]) if (id !== except) this.#closeConn(fx, id);
  }

  /** @returns {Conn[]} */
  #peers() {
    return [...this.#conns.values()].filter((c) => c.sub === 'PEER');
  }

  /**
   * S29: a source that already holds 2 PEERs loses its own oldest; otherwise, with the pool full, the oldest PEER of the
   * source that holds the most (ties: the source whose oldest socket is oldest). One eviction at most.
   * @param {string} address
   * @returns {number | null} the conn to evict
   */
  #evictionVictim(address) {
    const peers = this.#peers();
    const bySource = new Map();
    for (const peer of peers) {
      const list = bySource.get(peer.address) ?? [];
      list.push(peer);
      bySource.set(peer.address, list);
    }
    const own = bySource.get(address);
    if (own !== undefined && own.length >= C.peerPerSourceMax) return own[0].id;
    if (peers.length < C.peerPoolMax) return null;
    let best = null;
    for (const list of bySource.values()) {
      if (best === null || list.length > best.length || (list.length === best.length && list[0].seq < best[0].seq)) best = list;
    }
    return best === null ? null : best[0].id;
  }

  /** @param {{ conn: number, address: string }} e @param {HelperEffect[]} fx */
  #onAccept(e, fx) {
    if (this.#conns.has(e.conn)) return;
    if (this.#state !== 'LISTENING') {
      fx.push({ type: 'close', conn: e.conn });
      return;
    }
    const victim = this.#evictionVictim(e.address);
    if (victim !== null) this.#closeConn(fx, victim);
    this.#conns.set(e.conn, this.#newConn(e.conn, 'PEER', e.address));
    this.#startTimer(fx, `tls5:${e.conn}`, C.tlsHandshakeTimeoutMs);
  }

  /** @param {number} id @param {'PEER' | 'DIALED'} sub @param {string} address @returns {Conn} */
  #newConn(id, sub, address) {
    return { id, sub, seq: this.#seq++, address, tlsAddress: address, certDer: null, com: null, nh: null, name: '', port: 0 };
  }

  /** @param {{ conn: number, address: string }} e @param {HelperEffect[]} fx */
  #onDialed(e, fx) {
    if (this.#state !== 'REVERSE_DIAL' || this.#conns.has(e.conn)) {
      if (!this.#conns.has(e.conn)) fx.push({ type: 'close', conn: e.conn });
      return;
    }
    this.#closeAllConns(fx);
    this.#cancelTimer(fx, TIMER_IDS.reverseDial);
    this.#conns.set(e.conn, this.#newConn(e.conn, 'DIALED', e.address));
    this.#startTimer(fx, `tls5:${e.conn}`, C.tlsHandshakeTimeoutMs);
  }

  /** @param {Extract<HelperEvent, { type: 'tls_up' }>} e @param {HelperEffect[]} fx */
  #onTlsUp(e, fx) {
    const conn = this.#conns.get(e.conn);
    if (conn === undefined || conn.certDer !== null) return;
    const expected = this.#state === 'REVERSE_DIAL' ? 'DIALED' : this.#state === 'LISTENING' ? 'PEER' : null;
    const via = conn.sub === 'DIALED' ? 'dial' : 'listen';
    if (conn.sub !== expected || e.via !== via) return;
    // S9: no certificate (the shell reports null for `{}`), or an ALPN other than stow/1, ends the connection
    if (!(e.peerCertDer instanceof Uint8Array) || e.peerCertDer.length === 0 || e.alpn !== C.alpn) {
      this.#closeConn(fx, e.conn);
      return;
    }
    conn.certDer = Buffer.from(e.peerCertDer);
    conn.tlsAddress = e.address;
    this.#cancelTimer(fx, `tls5:${e.conn}`);
    this.#startTimer(fx, `hello5:${e.conn}`, C.helloTimeoutMs);
  }

  /** @param {number} id @param {HelperEffect[]} fx */
  #onBadLine(id, fx) {
    const conn = this.#conns.get(id);
    if (conn === undefined) return;
    if (this.#isEngaged(id)) {
      this.#fail(fx, 'connect.failed_protocol', 'bad_line');
      return;
    }
    this.#closeConn(fx, id);
  }

  /** @param {number} id @param {HelperEffect[]} fx */
  #onClosed(id, fx) {
    if (!this.#conns.has(id)) return;
    if (this.#isEngaged(id)) {
      this.#fail(fx, 'connect.failed_phone_closed', 'closed');
      return;
    }
    this.#dropConn(fx, id);
  }

  /**
   * A conn whose loss ends the pairing: the verified phone after the reveal, and the challenged conn of reverse pairing.
   * @param {number} id
   */
  #isEngaged(id) {
    if (this.#state === 'WAIT_HUMAN' || this.#state === 'PENDING') return this.#verified?.conn === id;
    return this.#state === 'REVERSE_CHALLENGED';
  }

  // ------------------------------------------------------------------------------------------------ start, timers, keys

  /** @param {HelperEffect[]} fx */
  #start(fx) {
    this.#started = true;
    this.#startTimer(fx, TIMER_IDS.listen, C.listenWindowMs);
    this.#startTimer(fx, TIMER_IDS.offer, C.reverseOfferMs);
  }

  /** @param {string} id @param {HelperEffect[]} fx */
  #onTimer(id, fx) {
    switch (id) {
      case TIMER_IDS.listen:
        if (this.#state === 'LISTENING' || this.#state === 'REVERSE_DIAL' || this.#state === 'REVERSE_CHALLENGED') this.#fail(fx, 'connect.failed_timeout', 'listen_window');
        return;
      case TIMER_IDS.offer:
        if (this.#state === 'LISTENING' && !this.#helloVerified) fx.push({ type: 'print', id: 'connect.offer_reverse', params: {} });
        return;
      case TIMER_IDS.human:
        if (this.#state === 'WAIT_HUMAN') this.#fail(fx, 'connect.failed_timeout', 'human_window');
        return;
      case TIMER_IDS.pending:
        if (this.#state === 'PENDING') this.#fail(fx, 'connect.failed_timeout', 'pending_window');
        return;
      case TIMER_IDS.reverseDial:
        if (this.#state === 'REVERSE_DIAL') fx.push({ type: 'print', id: 'connect.reverse_failed', params: {} });
        return;
      default:
        break;
    }
    const m = CONN_TIMER_RE.exec(id);
    if (m === null) return;
    const kind = m[1];
    const conn = this.#conns.get(Number(m[2]));
    if (conn === undefined) return;
    const phase = kind === 'tls5' ? conn.certDer === null && conn.sub !== 'CHALLENGED'
      : kind === 'hello5' ? conn.certDer !== null && conn.sub !== 'CHALLENGED'
        : conn.sub === 'CHALLENGED';
    if (!phase) return;
    if (kind === 'reveal2' && this.#state === 'REVERSE_CHALLENGED') {
      this.#fail(fx, 'connect.failed_timeout', 'reveal_window');
      return;
    }
    if (kind === 'reveal2' && this.#state !== 'LISTENING') return;
    this.#closeConn(fx, conn.id);
  }

  /** @param {HelperEffect[]} fx */
  #onKeyP(fx) {
    if (this.#state !== 'LISTENING' && this.#state !== 'REVERSE_DIAL') return;
    // the forward listener and every socket on it are closed; `hello` is accepted on the dialed connection only (2.8)
    fx.push({ type: 'close_listener' });
    this.#closeAllConns(fx);
    this.#cancelTimer(fx, TIMER_IDS.offer);
    this.#state = 'REVERSE_DIAL';
    fx.push({ type: 'print', id: 'connect.reverse_ask_address', params: {} });
    this.#cancelTimer(fx, TIMER_IDS.reverseDial);
    this.#startTimer(fx, TIMER_IDS.reverseDial, C.reverseDialTimeoutMs);
  }

  /** @param {HelperEffect[]} fx */
  #onCancel(fx) {
    if (this.#state === 'PAIRED') {
      this.#finishUntested(fx, 'cancelled');
      return;
    }
    this.#fail(fx, 'connect.failed_cancelled', 'cancelled');
  }

  /** @param {HelperEffect[]} fx */
  #onReverseFailed(fx) {
    if (this.#state !== 'REVERSE_DIAL') return;
    this.#closeAllConns(fx);
    fx.push({ type: 'print', id: 'connect.reverse_failed', params: {} });
  }

  // ------------------------------------------------------------------------------------------------ frames

  /** @param {number} id @param {Frame} frame @param {HelperEffect[]} fx */
  #onFrame(id, frame, fx) {
    switch (this.#state) {
      case 'LISTENING':
      case 'REVERSE_DIAL':
        this.#onPreRevealFrame(id, frame, fx);
        return;
      case 'REVERSE_CHALLENGED':
        if (this.#conns.get(id)?.sub !== 'CHALLENGED') return;
        if (frame.t === 'reveal') this.#onReveal(id, frame, fx);
        else this.#fail(fx, 'connect.failed_protocol', 'unexpected_frame');
        return;
      case 'WAIT_HUMAN':
        this.#onHumanFrame(id, frame, fx);
        return;
      case 'PENDING':
        if (id === this.#verified?.conn && frame.t === 'done') this.#onDone(fx);
        else this.#fail(fx, 'connect.failed_protocol', 'unexpected_frame');
        return;
      default:
        return;
    }
  }

  /** LISTENING and REVERSE_DIAL: only a hello on a PEER or the dialed conn, then a reveal on the challenged conn, mean anything. @param {number} id @param {Frame} frame @param {HelperEffect[]} fx */
  #onPreRevealFrame(id, frame, fx) {
    const conn = this.#conns.get(id);
    if (conn === undefined) return;
    if (frame.t === 'hello' && conn.sub !== 'CHALLENGED' && conn.certDer !== null) {
      this.#onHello(conn, frame, fx);
      return;
    }
    if (frame.t === 'reveal' && conn.sub === 'CHALLENGED') {
      this.#onReveal(id, frame, fx);
      return;
    }
    this.#closeConn(fx, id);
  }

  /** @param {Conn} conn @param {Extract<Frame, { t: 'hello' }>} hello @param {HelperEffect[]} fx */
  #onHello(conn, hello, fx) {
    const k = this.#k;
    if (k === null || conn.certDer === null) return;
    const wellFormed = hello.v === C.protocolVersion && hello.m === C.methodQrWire && isBytes(hello.com, 32) && isBytes(hello.mac0, 32)
      && typeof hello.name === 'string' && Number.isInteger(hello.port) && hello.port >= C.portMin && hello.port <= C.portMax;
    // fpP is the hash of the certificate the TLS socket showed, never a frame field (S109)
    const verified = wellFormed && ctEquals(hello.mac0, mac0(k, fingerprint(conn.certDer), hello.com));
    const challenged = [...this.#conns.values()].filter((c) => c.sub === 'CHALLENGED').length;
    if (!verified || challenged >= C.challengedMax) {
      this.#closeConn(fx, conn.id); // a bad mac0 gets zero bytes back and burns nothing (S23, S30)
      return;
    }
    conn.sub = 'CHALLENGED';
    conn.com = Buffer.from(hello.com);
    conn.name = sanitizeLabel(hello.name);
    conn.port = hello.port;
    conn.nh = Buffer.from(this.#randomBytes(16));
    this.#helloVerified = true;
    if (this.#state === 'REVERSE_DIAL') this.#state = 'REVERSE_CHALLENGED';
    this.#cancelTimer(fx, `hello5:${conn.id}`);
    fx.push({ type: 'send', conn: conn.id, frame: { t: 'challenge', v: C.protocolVersion, nh: Buffer.from(conn.nh), name: this.#hostLabel } });
    this.#startTimer(fx, `reveal2:${conn.id}`, C.revealTimeoutMs);
  }

  /** @param {number} id @param {Extract<Frame, { t: 'reveal' }>} reveal @param {HelperEffect[]} fx */
  #onReveal(id, reveal, fx) {
    const conn = this.#conns.get(id);
    const k = this.#k;
    const reverse = this.#state === 'REVERSE_CHALLENGED';
    if (conn === undefined || k === null || conn.certDer === null || conn.com === null || conn.nh === null) return;
    let ok = false;
    if (isBytes(reveal.np, 16) && isBytes(reveal.mac, 32)) {
      const fpP = fingerprint(conn.certDer);
      // both checks always run: a failed commitment does not skip the MAC comparison
      const commitmentOk = ctEquals(commit(reveal.np), conn.com);
      const macOk = ctEquals(macP(k, fpP, this.#fpH, conn.nh, reveal.np), reveal.mac);
      ok = commitmentOk && macOk;
    }
    if (!ok) {
      if (reverse) this.#fail(fx, 'connect.failed_protocol', 'bad_reveal');
      else this.#closeConn(fx, id); // that connection only; the secret is not burnt
      return;
    }
    this.#acceptReveal(conn, reveal.np, fx);
  }

  /** First verified reveal: the secret is burnt, every other socket goes, the human steps start. @param {Conn} conn @param {Buffer} np @param {HelperEffect[]} fx */
  #acceptReveal(conn, np, fx) {
    const k = /** @type {Buffer} */ (this.#k);
    const certDer = /** @type {Buffer} */ (conn.certDer);
    const nh = /** @type {Buffer} */ (conn.nh);
    const fpP = fingerprint(certDer);
    this.#verified = { conn: conn.id, fpP, certDer, nh, np: Buffer.from(np), name: conn.name, port: conn.port, address: conn.tlsAddress };
    this.#code = codeP(k, fpP, this.#fpH, nh, np);
    this.#secretLive = false;
    this.#state = 'WAIT_HUMAN';
    this.#closeAllConns(fx, conn.id);
    this.#cancelTimer(fx, `reveal2:${conn.id}`);
    fx.push({ type: 'close_listener' });
    this.#cancelTimer(fx, TIMER_IDS.listen);
    this.#cancelTimer(fx, TIMER_IDS.offer);
    this.#cancelTimer(fx, TIMER_IDS.reverseDial);
    fx.push({ type: 'send', conn: conn.id, frame: { t: 'proof', mac: macH(k, this.#fpH, fpP, np, nh) } });
    this.#startTimer(fx, TIMER_IDS.human, C.humanWindowMs);
    fx.push({ type: 'print', id: 'connect.phone_prompt', params: { name: conn.name, shortId: shortId(fpP) } });
  }

  /** @param {number} id @param {Frame} frame @param {HelperEffect[]} fx */
  #onHumanFrame(id, frame, fx) {
    if (frame.t !== 'allow' || id !== this.#verified?.conn || this.#allowSeen) {
      this.#fail(fx, 'connect.failed_protocol', 'unexpected_frame');
      return;
    }
    this.#allowSeen = true;
    this.#maybeConfirm(fx);
  }

  // ------------------------------------------------------------------------------------------------ the typed code

  /** @param {string} text @param {HelperEffect[]} fx */
  #onCode(text, fx) {
    if (this.#state !== 'WAIT_HUMAN' || this.#codeOk || this.#code === null) return;
    // spaces and dashes are for reading; anything else that is not 6 ASCII digits is malformed and counts for nothing (S42)
    const entered = String(text).replace(/[ -]/g, '');
    if (!CODE_RE.test(entered)) {
      fx.push({ type: 'print', id: 'connect.code_malformed', params: {} });
      return;
    }
    if (ctEquals(Buffer.from(entered, 'latin1'), Buffer.from(this.#code, 'latin1'))) {
      this.#codeOk = true;
      this.#maybeConfirm(fx);
      return;
    }
    if (this.#wrong.has(entered)) {
      fx.push({ type: 'print', id: 'connect.code_repeat', params: {} });
      return;
    }
    this.#wrong.add(entered);
    if (this.#wrong.size >= C.maxWrongCodes) {
      this.#fail(fx, 'connect.failed_codes', 'wrong_codes');
      return;
    }
    fx.push({ type: 'print', id: 'connect.code_wrong', params: { left: C.maxWrongCodes - this.#wrong.size } });
  }

  /** Both human facts are in: send `confirm`, keep the key and the record in memory only. @param {HelperEffect[]} fx */
  #maybeConfirm(fx) {
    const verified = this.#verified;
    const k = this.#k;
    if (!this.#codeOk || !this.#allowSeen || verified === null || k === null) return;
    this.#state = 'PENDING';
    this.#record = {
      id: longId(this.#fpH),
      fpH: b64u(this.#fpH),
      fpP: b64u(verified.fpP),
      phoneCertPem: certificatePem(verified.certDer),
      certPem: this.#identity.certPem,
      keyPem: this.#identity.keyPem,
      phoneLabel: verified.name,
      host: verified.address,
      port: verified.port,
      createdAt: isoTimestamp(this.#now()),
      lastUsedAt: null,
      state: 'active',
    };
    fx.push({ type: 'send', conn: verified.conn, frame: { t: 'confirm', mac: confirm(k, verified.fpP, this.#fpH, verified.nh, verified.np) } });
    this.#cancelTimer(fx, TIMER_IDS.human);
    this.#startTimer(fx, TIMER_IDS.pending, C.pendingWindowMs);
  }

  /** The phone wrote "active" and said so: only now does the key reach the disk, in one write. @param {HelperEffect[]} fx */
  #onDone(fx) {
    const record = this.#record;
    if (record === null) return;
    this.#state = 'PAIRED';
    this.#cancelTimer(fx, TIMER_IDS.pending);
    fx.push({ type: 'write_store', record: { ...record } });
  }

  // ------------------------------------------------------------------------------------------------ after the write

  /** @param {boolean} ok @param {HelperEffect[]} fx */
  #onStoreDone(ok, fx) {
    if (this.#state !== 'PAIRED' || this.#linkTestStarted || this.#record === null) return;
    if (!ok) {
      this.#fail(fx, 'connect.failed_store', 'store');
      return;
    }
    this.#linkTestStarted = true;
    fx.push({ type: 'close_listener' });
    fx.push({ type: 'link_test', record: { ...this.#record } });
    fx.push({ type: 'print', id: 'connect.testing_link', params: {} });
  }

  /** @param {Extract<HelperEvent, { type: 'link_test' }>} e @param {HelperEffect[]} fx */
  #onLinkTest(e, fx) {
    if (this.#state !== 'PAIRED' || !this.#linkTestStarted) return;
    if (!e.ok) {
      this.#finishUntested(fx, e.cause ?? 'link_test');
      return;
    }
    const name = this.#record?.phoneLabel ?? C.labelEmpty;
    this.#state = 'TESTED';
    this.#dropSecrets(fx);
    fx.push({ type: 'print', id: 'connect.paired_tested', params: { name } });
    fx.push({ type: 'print', id: 'connect.next_step', params: {} });
    fx.push({ type: 'finish', outcome: 'paired_tested' });
  }

  /** @param {HelperEffect[]} fx @param {string} reason */
  #finishUntested(fx, reason) {
    this.#state = 'UNTESTED';
    this.#dropSecrets(fx);
    fx.push({ type: 'print', id: 'connect.paired_untested', params: {} });
    fx.push({ type: 'print', id: 'connect.causes', params: {} });
    fx.push({ type: 'finish', outcome: 'paired_untested', reason });
  }

  // ------------------------------------------------------------------------------------------------ the end

  /** Every failure path: nothing was written, every socket and timer goes, the secrets are dropped. @param {HelperEffect[]} fx @param {string} textId @param {string} reason */
  #fail(fx, textId, reason) {
    this.#state = 'FAILED';
    fx.push({ type: 'close_listener' });
    this.#closeAllConns(fx);
    for (const id of [...this.#timers]) this.#cancelTimer(fx, id);
    this.#dropSecrets(fx);
    fx.push({ type: 'print', id: textId, params: {} });
    fx.push({ type: 'finish', outcome: 'failed', reason });
  }

  /** Best effort: JavaScript cannot guarantee that memory is overwritten. @param {HelperEffect[]} fx */
  #dropSecrets(fx) {
    this.#secretLive = false;
    this.#k?.fill(0);
    this.#k = null;
    this.#code = null;
    this.#record = null;
    if (this.#verified !== null) {
      this.#verified.np.fill(0);
      this.#verified.nh.fill(0);
    }
    this.#conns.clear();
    fx.push({ type: 'drop_secrets' });
  }
}
