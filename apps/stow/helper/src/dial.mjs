// @ts-check
// Pinned dial, subnet search, link (api-link-v1 section 7.3, spec 3.1, 3.2, 3.4).
import { pinMatches, unb64u } from './bytes.mjs';
import { C } from './constants.mjs';
import { StowError } from './errors.mjs';
import { ByteLineSplitter, classifyLine, encodeFrame } from './frames.mjs';

/** @typedef {import('./cli.mjs').Deps} Deps */
/** @typedef {import('./frames.mjs').Frame} Frame */
/** @typedef {import('./store.mjs').PairingFile} PairingFile */
/** @typedef {import('./store.mjs').Store} Store */
/** @typedef {import('node:tls').TLSSocket} TLSSocket */
/** @typedef {(id: string, params?: Record<string, string | number>) => void} NoticeFn */

/** Codes of the dial errors (section 7.8). */
export const DIAL_ERROR_CODES = Object.freeze(['dial_refused', 'dial_unreachable', 'dial_timeout', 'dial_pin', 'dial_tls', 'dial_closed', 'dial_no_ready']);

/** A failed attempt that is worth another try: the phone may be asleep, busy or somewhere else. */
const RETRYABLE = new Set(['dial_refused', 'dial_unreachable', 'dial_timeout']);
const KEEP_ALIVE_MS = 15000;
const STRICT_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const BYE_REASONS = new Set(['removed', 'busy', 'version', 'helper_too_old', 'shutdown', 'not_approved']);
/** TLS verification failures: a host that does not hold the pinned key never gets as far as `checkServerIdentity`. */
const PIN_FAILURE_CODES = new Set(['DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY']);

export class DialError extends StowError {
  /**
   * `byeReason` is set only for dial_closed after a `bye` frame (removed, busy, version, helper_too_old, shutdown,
   * not_approved), else null.
   * @param {string} code one of DIAL_ERROR_CODES
   * @param {string | null} [byeReason]
   */
  constructor(code, byeReason = null) {
    super(code, `dial failed: ${code}`);
    /** @type {string | null} */
    this.byeReason = byeReason;
  }
}

/**
 * @typedef {Object} PhoneLink
 * @property {{ app: string, minHelper: string | null }} ready
 * @property {{ host: string, port: number }} address
 * @property {(line: Uint8Array) => void} send
 * @property {(cb: (line: Uint8Array) => void) => void} onLine
 * @property {(cb: (frame: Frame) => void) => void} onControl
 * @property {(cb: (reason: string) => void) => void} onClose
 * @property {() => void} close
 * @property {(reason: string) => Promise<void>} sayBye  writes one `bye` frame, flushes it and closes the socket (the link is over); resolves when that is done
 */

/** @param {string} s @returns {[number, number, number] | null} */
export function parseStrictSemver(s) {
  const m = typeof s === 'string' ? STRICT_SEMVER.exec(s) : null;
  return m === null ? null : [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** @param {[number, number, number]} a @param {[number, number, number]} b @returns {-1 | 0 | 1} */
export function compareSemver(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/** What a failed TLS connect means (F10). Never carries the peer's text. @param {unknown} error @returns {DialError} */
function dialErrorOf(error) {
  const code = typeof error === 'object' && error !== null ? /** @type {{ code?: unknown }} */ (error).code : undefined;
  const message = error instanceof Error ? error.message : '';
  if (code === 'ECONNREFUSED') return new DialError('dial_refused');
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'EHOSTDOWN') return new DialError('dial_unreachable');
  if (code === 'ETIMEDOUT') return new DialError('dial_timeout');
  if (typeof code === 'string' && (PIN_FAILURE_CODES.has(code) || code.startsWith('CERT_'))) return new DialError('dial_pin');
  if (message === 'pin') return new DialError('dial_pin');
  return new DialError('dial_tls');
}

/**
 * A dial that can be aborted from outside (the request clock, the end of a search).
 * @typedef {{ promise: Promise<TLSSocket>, abort: () => void }} RunningDial
 */

/**
 * @param {Deps} deps
 * @param {{ host: string, port: number, certPem: string, keyPem: string, phoneCertPem: string, pin: Uint8Array, timeoutMs?: number }} o
 * @returns {RunningDial}
 */
function startPinnedDial(deps, o) {
  const timeoutMs = o.timeoutMs ?? C.dialTimeoutMs;
  /** @type {(socket: TLSSocket) => void} */ let resolve = () => {};
  /** @type {(error: DialError) => void} */ let reject = () => {};
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  let settled = false;
  /** @type {{ cancel(): void } | null} */ let timer = null;

  const socket = deps.tls.connect({
    host: o.host,
    port: o.port,
    cert: o.certPem,
    key: o.keyPem,
    ca: [o.phoneCertPem],
    minVersion: 'TLSv1.3',
    maxVersion: 'TLSv1.3',
    rejectUnauthorized: true,
    ALPNProtocols: [C.alpn],
    // the pin decides: all 32 bytes of the SHA-256 of the certificate the phone presented
    checkServerIdentity: (_host, cert) => {
      const raw = /** @type {{ raw?: unknown }} */ (cert)?.raw;
      return raw instanceof Uint8Array && pinMatches(raw, o.pin) ? undefined : new Error('pin');
    },
  });
  /** @param {DialError} error */
  const fail = (error) => {
    if (settled) return;
    settled = true;
    timer?.cancel();
    socket.destroy();
    reject(error);
  };
  timer = deps.clock.setTimer(timeoutMs, () => fail(new DialError('dial_timeout')));
  socket.once('secureConnect', () => {
    if (settled) return;
    settled = true;
    timer?.cancel();
    socket.setKeepAlive(true, KEEP_ALIVE_MS);
    resolve(socket);
  });
  // after the dial is settled the owner of the socket installs its own handler; before that every error is the dial's
  socket.on('error', (error) => fail(dialErrorOf(error)));
  socket.once('close', () => fail(new DialError('dial_tls')));
  return { promise, abort: () => fail(new DialError('dial_timeout')) };
}

/**
 * EXACTLY `deps.tls.connect({ host, port, cert, key, ca: [phoneCertPem], minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3',
 * rejectUnauthorized: true, ALPNProtocols: ['stow/1'], checkServerIdentity })`; times out at C.dialTimeoutMs (3000, P31) or at `o.timeoutMs` when given (`searchSubnet` passes C.searchPerCandidateMs, 2000);
 * resolves on 'secureConnect'. Errors are DialError with the codes of section 7.3 (F10).
 * @param {Deps} deps
 * @param {{ host: string, port: number, certPem: string, keyPem: string, phoneCertPem: string, pin: Uint8Array, timeoutMs?: number }} o
 * @returns {Promise<TLSSocket>}
 */
export function pinnedDial(deps, o) {
  return startPinnedDial(deps, o).promise;
}

/**
 * Sends `open` at once and counts from the moment TLS is up. Case 1 (the link test, `doctor`): `ready` within 10 s, a notice
 * after 2 s. Case 2 (`waitForApproval`, `run`): the notice after 2 s, then 70 s more, 72 s in all. The link is up only after
 * `ready` (S50).
 * @param {Deps} deps
 * @param {TLSSocket} socket
 * @param {{ helperVersion: string, clientLabel: string, onNotice: NoticeFn, onApprovalWait?: (waiting: boolean) => void, waitForApproval?: boolean }} o
 * @returns {Promise<PhoneLink>}
 */
export function openLink(deps, socket, o) {
  return new Promise((resolve, reject) => {
    const splitter = new ByteLineSplitter({ maxLine: C.maxLine });
    /** @type {{ cancel(): void }[]} */ let waitTimers = [];
    /** @type {{ cancel(): void } | null} */ let pingTimer = null;
    /** @type {{ cancel(): void } | null} */ let silenceTimer = null;
    /** @type {((line: Uint8Array) => void)[]} */ const lineHandlers = [];
    /** @type {((frame: Frame) => void)[]} */ const controlHandlers = [];
    /** @type {((reason: string) => void)[]} */ const closeHandlers = [];
    let up = false;
    let ended = false;
    let approvalWaiting = false;
    let pingCounter = 0;
    /** @type {{ app: string, minHelper: string | null }} */ let ready = { app: '', minHelper: null };

    const cancelWait = () => {
      for (const t of waitTimers) t.cancel();
      waitTimers = [];
      if (approvalWaiting) {
        approvalWaiting = false;
        o.onApprovalWait?.(false);
      }
    };
    const cancelKeepAlive = () => {
      pingTimer?.cancel();
      silenceTimer?.cancel();
      pingTimer = null;
      silenceTimer = null;
    };
    /** @param {string} reason */
    const closeLink = (reason) => {
      if (ended) return;
      ended = true;
      cancelWait();
      cancelKeepAlive();
      socket.destroy();
      for (const handler of closeHandlers) handler(reason);
    };
    /** @param {DialError} error */
    const failDial = (error) => {
      if (ended) return;
      ended = true;
      cancelWait();
      cancelKeepAlive();
      socket.destroy();
      reject(error);
    };
    /** @param {Frame} frame */
    const write = (frame) => {
      if (!socket.destroyed) socket.write(encodeFrame(frame));
    };
    const schedulePing = () => {
      pingTimer = deps.clock.setTimer(C.pingIdleMs, () => {
        write({ t: 'ping', n: pingCounter++ });
        schedulePing();
      });
    };
    // any received byte resets both keep-alive timers (S56)
    const touch = () => {
      cancelKeepAlive();
      if (!up || ended) return;
      schedulePing();
      silenceTimer = deps.clock.setTimer(C.silenceLimitMs, () => closeLink('silence'));
    };

    /** @param {Frame} frame */
    const onFrameBeforeReady = (frame) => {
      if (frame.t === 'ready' && frame.v === C.protocolVersion) {
        cancelWait();
        up = true;
        ready = { app: frame.app, minHelper: parseStrictSemver(frame.minHelper) === null ? null : frame.minHelper };
        touch();
        resolve(link);
      } else if (frame.t === 'bye') {
        failDial(new DialError('dial_closed', BYE_REASONS.has(frame.reason) ? frame.reason : null));
      } else if (frame.t === 'ping') {
        write({ t: 'pong', n: frame.n });
      } else if (frame.t !== 'pong') {
        failDial(new DialError('link_protocol'));
      }
    };
    /** @param {Frame} frame */
    const onFrameAfterReady = (frame) => {
      if (frame.t === 'ping') write({ t: 'pong', n: frame.n });
      else if (frame.t === 'pong') return;
      else if (frame.t === 'bye') for (const handler of controlHandlers) handler(frame);
      else closeLink('protocol');
    };
    /** @param {Uint8Array} chunk */
    const onData = (chunk) => {
      if (ended) return;
      for (const raw of splitter.add(chunk)) {
        if (ended) return;
        const line = classifyLine(raw, { phase: 'session' });
        if (line.kind === 'refused') {
          if (up) closeLink('protocol'); else failDial(new DialError('link_protocol'));
          return;
        }
        if (line.kind === 'mcp') {
          if (!up) failDial(new DialError('link_protocol'));
          else for (const handler of lineHandlers) handler(raw);
        } else if (up) onFrameAfterReady(line.frame);
        else onFrameBeforeReady(line.frame);
      }
      if (splitter.overflowed && !ended) {
        if (up) closeLink('protocol'); else failDial(new DialError('link_protocol'));
        return;
      }
      touch();
    };
    const onEnd = () => {
      if (up) closeLink('closed'); else failDial(new DialError('dial_closed'));
    };

    /** @type {PhoneLink} */
    const link = {
      get ready() { return ready; },
      address: { host: String(socket.remoteAddress ?? ''), port: Number(socket.remotePort ?? 0) },
      send: (line) => {
        if (!up || ended || socket.destroyed) return;
        socket.write(Buffer.concat([line, Buffer.from('\n')]));
      },
      onLine: (cb) => { lineHandlers.push(cb); },
      onControl: (cb) => { controlHandlers.push(cb); },
      onClose: (cb) => { closeHandlers.push(cb); },
      close: () => closeLink('closed'),
      sayBye: (reason) => new Promise((done) => {
        if (!up || ended || socket.destroyed) {
          done();
          return;
        }
        ended = true; // the link is over: no later close event answers anything
        cancelKeepAlive();
        const finish = () => {
          socket.destroy();
          done();
        };
        socket.once('error', finish);
        socket.once('close', finish);
        socket.end(encodeFrame({ t: 'bye', reason: /** @type {import('./frames.mjs').ByeReasonCode} */ (reason) }), finish);
      }),
    };

    socket.on('data', onData);
    socket.on('error', onEnd);
    socket.on('end', onEnd);
    socket.on('close', onEnd);

    write({ t: 'open', v: C.protocolVersion, helper: o.helperVersion, client: o.clientLabel });
    waitTimers.push(deps.clock.setTimer(C.approvalNoticeAfterMs, () => {
      o.onNotice('run.waiting_approval');
      if (o.waitForApproval === true) {
        approvalWaiting = true;
        o.onApprovalWait?.(true);
        waitTimers.push(deps.clock.setTimer(C.readyWaitApprovalMs, () => failDial(new DialError('dial_no_ready'))));
      }
    }));
    if (o.waitForApproval !== true) waitTimers.push(deps.clock.setTimer(C.linkTestTimeoutMs, () => failDial(new DialError('dial_no_ready'))));
  });
}

/**
 * Every other address of the /24 of `host`, .1 to .254, in order.
 * @param {string} host
 * @returns {string[]}
 */
function subnetCandidates(host) {
  const parts = host.split('.');
  const prefix = parts.slice(0, 3).join('.');
  /** @type {string[]} */ const out = [];
  for (let i = 1; i <= 254; i++) if (`${prefix}.${i}` !== host) out.push(`${prefix}.${i}`);
  return out;
}

/**
 * @typedef {Object} RunningSearch
 * @property {Promise<{ host: string, socket: TLSSocket } | null>} promise  the first candidate that completed the pinned dial, still open
 * @property {() => void} abort
 */

/**
 * @param {Deps} deps
 * @param {{ host: string, port: number, certPem: string, keyPem: string, phoneCertPem: string, pin: Uint8Array, parallel?: number }} o
 * @returns {RunningSearch}
 */
function startSearch(deps, o) {
  const candidates = subnetCandidates(o.host);
  const parallel = o.parallel ?? C.searchParallel;
  /** @type {Set<RunningDial>} */ const running = new Set();
  /** @type {(r: { host: string, socket: TLSSocket } | null) => void} */ let finish = () => {};
  const promise = new Promise((resolve) => { finish = resolve; });
  let next = 0;
  let ended = false;

  const abortAll = () => {
    for (const dial of running) dial.abort();
    running.clear();
  };
  /** @param {{ host: string, socket: TLSSocket } | null} result */
  const end = (result) => {
    if (ended) return;
    ended = true;
    abortAll();
    finish(result);
  };
  const launch = () => {
    while (!ended && running.size < parallel && next < candidates.length) {
      const host = candidates[next++];
      // a candidate gets the normal pinned dial: a host with another key fails closed and never gets the client certificate (S7)
      const dial = startPinnedDial(deps, { ...o, host, timeoutMs: C.searchPerCandidateMs });
      running.add(dial);
      dial.promise.then(
        (socket) => {
          running.delete(dial);
          if (ended) socket.destroy();
          else end({ host, socket });
        },
        () => {
          running.delete(dial);
          if (ended) return;
          if (next >= candidates.length && running.size === 0) end(null);
          else launch();
        },
      );
    }
  };
  launch();
  return { promise, abort: () => end(null) };
}

/**
 * The other 253 addresses of host's /24, 64 at a time, each a full pinned dial of exactly `C.searchPerCandidateMs` (2 s, P31);
 * first success wins; the others are aborted. The caller updates the stored address.
 * @param {Deps} deps
 * @param {{ host: string, port: number, certPem: string, keyPem: string, phoneCertPem: string, pin: Uint8Array, parallel?: number }} o
 * @returns {Promise<{ host: string } | null>}
 */
export async function searchSubnet(deps, o) {
  const found = await startSearch(deps, o).promise;
  if (found === null) return null;
  found.socket.destroy();
  return { host: found.host };
}

/**
 * One request's way to a link (spec 3.4): the dial to the stored address, once the search of the /24 when that failed as
 * refused, unreachable or timed out, then retries after 1, 2, 4, 8, 16, 30 s ... until the request clock ends. A refusal
 * (dial_refused: the phone answers, nothing listens) is final after the one search, and the call ends at most
 * `C.refusedEndMs` after it (S229); only an address that does not answer waits for the clock and the retries. The clock runs
 * from the call to the moment TLS is up and is then stopped for good, so the wait for the owner's tap is not on it (P27).
 * dial_pin, dial_tls, dial_closed and dial_no_ready are final.
 * `signal` (the session's end, or the last waiting request cancelled): the attempt, the search and the waits stop at once, every
 * socket is destroyed and the call rejects with dial_timeout.
 * @param {Deps} deps
 * @param {{ pairing: PairingFile, store: Pick<Store, 'update'>, helperVersion: string, clientLabel: string, onNotice: NoticeFn, onApprovalWait?: (waiting: boolean) => void, requestClockMs?: number, waitForApproval?: boolean, signal?: AbortSignal }} o
 * @returns {Promise<PhoneLink>}
 */
export function dialPhone(deps, o) {
  const { pairing } = o;
  const dialOptions = {
    host: pairing.host,
    port: pairing.port,
    certPem: pairing.certPem,
    keyPem: pairing.keyPem,
    phoneCertPem: pairing.phoneCertPem,
    pin: unb64u(pairing.fpP),
  };
  return new Promise((resolve, reject) => {
    let expired = false;
    let finished = false;
    /** @type {{ abort: () => void } | null} */ let current = null;
    /** @type {{ cancel(): void }[]} */ const timers = [];
    /** @type {{ cancel(): void } | null} */ let clockTimer = null;

    const cancelTimers = () => {
      for (const t of timers.splice(0)) t.cancel();
      clockTimer?.cancel();
      clockTimer = null;
      o.signal?.removeEventListener('abort', onAbort);
    };
    /** @param {DialError} error */
    const fail = (error) => {
      if (finished) return;
      finished = true;
      cancelTimers();
      reject(error);
    };
    const onAbort = () => {
      if (finished) return;
      expired = true;
      current?.abort();
      fail(new DialError('dial_timeout'));
    };
    if (o.signal?.aborted === true) {
      fail(new DialError('dial_timeout'));
      return;
    }
    o.signal?.addEventListener('abort', onAbort, { once: true });
    clockTimer = deps.clock.setTimer(o.requestClockMs ?? C.requestClockMs, () => {
      clockTimer = null;
      if (finished) return;
      expired = true;
      current?.abort();
      fail(new DialError('dial_timeout'));
    });

    /** @param {number} ms @returns {Promise<void>} */
    const sleep = (ms) => new Promise((wake) => {
      const timer = deps.clock.setTimer(ms, wake);
      timers.push(timer);
    });

    /** TLS is up: the request clock stops and the link handshake runs. @param {TLSSocket} socket */
    const link = async (socket) => {
      clockTimer?.cancel();
      clockTimer = null;
      current = { abort: () => socket.destroy() };
      const up = await openLink(deps, socket, {
        helperVersion: o.helperVersion,
        clientLabel: o.clientLabel,
        onNotice: o.onNotice,
        onApprovalWait: o.onApprovalWait,
        waitForApproval: o.waitForApproval ?? true,
      });
      if (finished) {
        up.close();
        return;
      }
      finished = true;
      cancelTimers();
      resolve(up);
    };

    const run = async () => {
      let searched = false;
      let waits = 0;
      for (let attempt = 0; !expired; attempt++) {
        const dial = startPinnedDial(deps, dialOptions);
        current = dial;
        let waking = null;
        if (attempt === 0) {
          waking = deps.clock.setTimer(C.wakingNoticeAfterMs, () => o.onNotice('run.waking'));
          timers.push(waking);
        }
        /** @type {TLSSocket | null} */ let socket = null;
        let refused = false;
        try {
          socket = await dial.promise;
        } catch (error) {
          waking?.cancel();
          current = null;
          if (expired) return;
          if (!(error instanceof DialError) || !RETRYABLE.has(error.code)) return fail(error instanceof DialError ? error : new DialError('dial_tls'));
          refused = error.code === 'dial_refused';
        }
        waking?.cancel();
        current = null;
        if (expired) {
          socket?.destroy();
          return;
        }
        if (socket !== null) return link(socket);
        if (!searched) {
          searched = true;
          o.onNotice('run.searching', { cidr: `${pairing.host.split('.').slice(0, 3).join('.')}.0/24` });
          const search = startSearch(deps, dialOptions);
          current = search;
          // a refusal (S229): the phone answers, nothing listens; the search gets C.refusedEndMs and then the call ends
          const cap = refused ? deps.clock.setTimer(C.refusedEndMs, () => search.abort()) : null;
          if (cap !== null) timers.push(cap);
          const found = await search.promise;
          cap?.cancel();
          current = null;
          if (expired) {
            found?.socket.destroy();
            return;
          }
          if (found !== null) {
            await o.store.update(pairing.id, { host: found.host }).catch(() => {}); // a removed pairing or a failed write must not stop the link
            return link(found.socket);
          }
          o.onNotice('run.not_found');
        }
        if (refused) return fail(new DialError('dial_refused'));
        await sleep(C.retrySchedule[Math.min(waits++, C.retrySchedule.length - 1)]);
      }
      return undefined;
    };
    run().catch((error) => fail(error instanceof DialError ? error : new DialError('dial_tls')));
  });
}
