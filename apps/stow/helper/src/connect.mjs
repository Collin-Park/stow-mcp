// @ts-check
// `connect` shell: address choice, pairing listener, QR, event pump (api-link-v1 section 7.2).
// The protocol decisions are in the pure machine (pairing.mjs); this file only connects it to sockets, timers, the terminal and the store.
import { unb64u } from './bytes.mjs';
import { generateIdentity } from './cert.mjs';
import { exactLine } from './config.mjs';
import { C } from './constants.mjs';
import { pinnedDial, openLink } from './dial.mjs';
import { checkEnvironment } from './env.mjs';
import { StowError, diskProblem } from './errors.mjs';
import { EXIT } from './exit.mjs';
import { ByteLineSplitter, classifyLine, encodeFrame } from './frames.mjs';
import { chooseClient, installPrivateCopy, offerClientConfig } from './install.mjs';
import { isRfc1918, selectPairingAddress } from './netinfo.mjs';
import { HelperPairing } from './pairing.mjs';
import { renderQr } from './qr.mjs';
import { Store, resolveStoreRoot } from './store.mjs';
import { Terminal } from './terminal.mjs';
import { text } from './texts.mjs';
import { sanitizeLabel } from './sanitize.mjs';
import { shortDate } from './time.mjs';

/** @typedef {import('./cli.mjs').Deps} Deps */
/** @typedef {import('./pairing.mjs').HelperEvent} HelperEvent */
/** @typedef {import('./pairing.mjs').HelperEffect} HelperEffect */
/** @typedef {import('./store.mjs').PairingFile} PairingFile */
/** @typedef {import('node:net').Socket} NetSocket */
/** @typedef {import('node:tls').TLSSocket} TLSSocket */

/**
 * `deps.tls.createSecureContext({ cert, key, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' })`: the ONLY place that sets
 * the TLS versions of a pairing socket. Node ignores `minVersion` and `maxVersion` in the options of
 * `new tls.TLSSocket(raw, { secureContext, ... })`, so the versions must be in the context (M38).
 * @param {Pick<Deps, 'tls'>} deps
 * @param {{ certPem: string, keyPem: string }} o
 * @returns {import('node:tls').SecureContext}
 */
export function createPairingContext(deps, o) {
  return deps.tls.createSecureContext({ cert: o.certPem, key: o.keyPem, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' });
}

/**
 * `{ secureContext, isServer: true, requestCert: true, rejectUnauthorized: false, ALPNProtocols: ['stow/1'] }`; no
 * `minVersion` or `maxVersion` (see createPairingContext); no `handshakeTimeout` (the 5 s timer runs on deps.clock).
 * The one place that names these options (spec 3.1, P1). The certificate is not checked by TLS: the machine pins by hash.
 * @param {import('node:tls').SecureContext} secureContext
 * @returns {import('node:tls').TLSSocketOptions}
 */
export function pairingTlsOptions(secureContext) {
  return { secureContext, isServer: true, requestCert: true, rejectUnauthorized: false, ALPNProtocols: [C.alpn] };
}

/**
 * `new deps.tls.TLSSocket(raw, pairingTlsOptions(secureContext))`; used for every accepted socket of the forward
 * listener AND for the dialed socket of reverse pairing; the only place that builds a pairing TLS socket (S38). The
 * dialed socket is wrapped synchronously in its `connect` callback (M39).
 * @param {Pick<Deps, 'tls'>} deps
 * @param {import('node:net').Socket} raw
 * @param {import('node:tls').SecureContext} secureContext
 * @returns {import('node:tls').TLSSocket}
 */
export function wrapPairingSocket(deps, raw, secureContext) {
  return new deps.tls.TLSSocket(raw, pairingTlsOptions(secureContext));
}

/** S200: the id of the firewall hint for each system; the Windows text keeps the id `connect.firewall_hint`. */
const FIREWALL_HINT = Object.freeze({ darwin: 'connect.firewall_hint_darwin', linux: 'connect.firewall_hint_linux', win32: 'connect.firewall_hint' });
/** @param {string} answer */
const isYes = (answer) => /^(y|yes)$/i.test(answer.trim());

/** @param {string} ip @returns {number} the address as one number */
const ipv4Number = (ip) => ip.split('.').reduce((n, octet) => n * 256 + Number(octet), 0);

/**
 * S186: a refusal reason in words, never an internal token.
 * @param {string} reason
 * @param {{ ip?: string, found?: string[] }} [ctx]
 * @returns {string}
 */
function refusalWords(reason, ctx = {}) {
  const privateRanges = '192.168.x.x, 10.x.x.x or 172.16.x.x to 172.31.x.x';
  if (reason === 'public' && ctx.ip !== undefined && !/^\d{1,3}(\.\d{1,3}){3}$/.test(ctx.ip)) return 'that is not an IPv4 address like 192.168.1.20';
  switch (reason) {
    case 'public': return `it is not a private network address (${privateRanges})`;
    case 'not_local': return ctx.found !== undefined && ctx.found.length > 0
      ? `it is not an address of this computer; the Wi-Fi address found here is ${ctx.found.join(' or ')}`
      : 'it is not an address of this computer, and no private Wi-Fi address was found here';
    case 'none': return 'no private Wi-Fi address was found on this computer';
    case 'choice': return 'no valid number was typed';
    case 'format': return 'type it as <ip>:<port>, for example 192.168.1.20:49517';
    case 'port': return `the port must be between ${C.portMin} and ${C.portMax}`;
    case 'own': return 'that is the address of this computer, not of the phone';
    case 'subnet': return 'it is not on the same network as this computer';
    default: return 'it cannot be used';
  }
}

/** The fault of a reverse address typed by the owner, or the address itself. */
const REVERSE_ADDRESS = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/;

/**
 * One run of `connect`. Order: terminal check -> checkEnvironment -> Store.open -> selectPairingAddress -> generateIdentity
 * -> createPairingContext -> HelperPairing -> listener -> QR -> event pump -> install -> link test -> config question.
 * @param {Deps} deps
 * @param {{ client?: import('./install.mjs').ClientName, ip?: string }} o
 * @returns {Promise<number>}
 */
export async function runConnect(deps, o) {
  const term = new Terminal(deps);
  try {
    return await connect(deps, term, o);
  } finally {
    term.close();
  }
}

/**
 * @param {Deps} deps
 * @param {Terminal} term
 * @param {{ client?: import('./install.mjs').ClientName, ip?: string }} o
 * @returns {Promise<number>}
 */
async function connect(deps, term, o) {
  // a Node that is too old refuses first: it may not run the pairing code at all (S94); the terminal check (S33) comes next
  const nodeOnly = checkEnvironment({ env: {}, nodeVersion: deps.nodeVersion });
  if (!nodeOnly.ok) {
    term.printErr(text(nodeOnly.textId, nodeOnly.params));
    return EXIT.environment;
  }
  if (!deps.isTTY) {
    term.print(text('connect.not_terminal', { package: `${deps.installLines.name}@${deps.installLines.version}` }));
    return EXIT.usage;
  }
  const environment = checkEnvironment({ env: deps.env, nodeVersion: deps.nodeVersion });
  if (!environment.ok) {
    term.printErr(text(environment.textId, environment.params));
    return EXIT.environment;
  }
  const { root } = await resolveStoreRoot(deps);
  const store = await Store.open(deps, { dir: root, create: true });
  for (const id of store.notices) term.print(text(id));

  const chosen = await chooseAddress(deps, term, o.ip);
  if (chosen === null) return EXIT.failure;

  const identity = generateIdentity({ randomBytes: deps.randomBytes });
  const secureContext = createPairingContext(deps, { certPem: identity.certPem, keyPem: identity.keyPem });
  const machine = new HelperPairing({
    randomBytes: deps.randomBytes,
    identity: { certDer: identity.certDer, certPem: identity.certPem, keyPem: identity.keyPem },
    hostLabel: deps.hostname,
    now: () => deps.clock.now(),
  });

  /** @type {Map<number, { raw: NetSocket, tls: TLSSocket, splitter: ByteLineSplitter, dead: boolean, overflowReported: boolean }>} */
  const sockets = new Map();
  /** @type {Map<string, { cancel(): void }>} */
  const timers = new Map();
  /** @type {HelperEvent[]} */ const queue = [];
  /** @type {PairingFile | null} */ let record = null;
  /** @type {string | null} */ let privateBinPath = null;
  const cmd = exactLine(deps, ''); // S210: the line a person types, the same before and after the private copy exists
  /** @type {unknown} */ let copyError = null;
  let setupIncomplete = false;
  /** @type {string | null} */ let heldNextStep = null;
  let promptPrinted = false;
  let draining = false;
  let finished = false;
  let connCounter = 0;
  let listenerClosed = false;
  let reverseAsking = false;
  /** @type {NetSocket | null} */ let pendingDial = null;
  let dialReported = false;
  /** @type {(code: number) => void} */ let concluded = () => {};
  const exit = new Promise((resolve) => { concluded = resolve; });

  // ------------------------------------------------------------------------------------------------ sockets

  let started = false; // the pairing window runs only once the code is drawn (S198)
  const server = deps.net.createServer((raw) => {
    if (!started) { // a connection while the helper waits for a larger window: nobody has seen a code yet
      raw.on('error', () => {});
      raw.destroy();
      return;
    }
    const tlsSocket = wrapPairingSocket(deps, raw, secureContext);
    const conn = ++connCounter;
    adopt(conn, raw, tlsSocket, 'listen', raw.remoteAddress ?? '');
    dispatch({ type: 'tcp_accept', conn, address: raw.remoteAddress ?? '' });
  });
  server.on('error', () => {});
  const port = await listen(server, chosen.address);

  /**
   * @param {number} conn @param {NetSocket} raw @param {TLSSocket} tlsSocket @param {'listen' | 'dial'} via @param {string} address
   */
  function adopt(conn, raw, tlsSocket, via, address) {
    const entry = { raw, tls: tlsSocket, splitter: new ByteLineSplitter({ maxLine: C.preHelloMaxBytes }), dead: false, overflowReported: false };
    sockets.set(conn, entry);
    raw.on('error', () => {});
    tlsSocket.on('error', () => {});
    // a slot is released by the raw socket's own close, never by the end of the TLS handshake (M37)
    raw.once('close', () => {
      entry.dead = true;
      sockets.delete(conn);
      dispatch({ type: 'closed', conn });
    });
    tlsSocket.once('secure', () => {
      /** @type {Buffer | null} */ let der = null;
      try {
        const cert = /** @type {{ raw?: unknown }} */ (tlsSocket.getPeerCertificate(true));
        // a client that sent no certificate gives `{}`, which is truthy: only real DER bytes count (M39)
        if (Buffer.isBuffer(cert.raw)) der = cert.raw;
      } catch {
        der = null;
      }
      const alpn = typeof tlsSocket.alpnProtocol === 'string' ? tlsSocket.alpnProtocol : false;
      dispatch({ type: 'tls_up', conn, via, peerCertDer: der, alpn, address: raw.remoteAddress ?? address, port: raw.remotePort ?? 0 });
    });
    tlsSocket.on('data', (chunk) => onData(conn, entry, chunk));
  }

  /** @param {number} conn @param {{ splitter: ByteLineSplitter, dead: boolean, overflowReported: boolean }} entry @param {Buffer} chunk */
  function onData(conn, entry, chunk) {
    if (entry.dead || finished) return;
    for (const line of entry.splitter.add(chunk)) {
      if (entry.dead) return;
      const classified = classifyLine(line, { phase: 'pairing' });
      if (classified.kind === 'control') dispatch({ type: 'frame', conn, frame: classified.frame });
      else dispatch({ type: 'bad_line', conn, reason: classified.kind === 'refused' ? classified.reason : 'not_control' });
    }
    if (entry.splitter.overflowed && !entry.dead && !entry.overflowReported) {
      entry.overflowReported = true;
      dispatch({ type: 'bad_line', conn, reason: 'too_long' });
    }
  }

  /** @param {number} conn */
  function destroyConn(conn) {
    const entry = sockets.get(conn);
    if (entry === undefined) return;
    entry.dead = true;
    entry.tls.destroy();
    entry.raw.destroy();
  }

  function closeListener() {
    if (listenerClosed) return;
    listenerClosed = true;
    server.close();
  }

  // ------------------------------------------------------------------------------------------------ the event pump

  /** @param {HelperEvent} event */
  function dispatch(event) {
    if (finished) return;
    queue.push(event);
    if (draining) return;
    draining = true;
    try {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        for (const effect of machine.handle(next)) execute(effect);
      }
    } finally {
      draining = false;
    }
  }

  /** @param {HelperEffect} effect */
  function execute(effect) {
    switch (effect.type) {
      case 'send': {
        const entry = sockets.get(effect.conn);
        if (entry !== undefined && !entry.dead) entry.tls.write(encodeFrame(effect.frame));
        break;
      }
      case 'close': destroyConn(effect.conn); break;
      case 'close_listener': closeListener(); break;
      case 'timer_start': startTimer(effect.id, effect.ms); break;
      case 'timer_cancel': timers.get(effect.id)?.cancel(); timers.delete(effect.id); break;
      case 'print': printEffect(effect.id, effect.params); break;
      case 'write_store': void persist(effect.record); break;
      case 'link_test': void runLinkTest(effect.record); break;
      case 'finish': void conclude(effect.outcome); break;
      default: break; // drop_secrets: the machine zeroes what it can; `dial` is not used (the shell dials the reverse address itself)
    }
  }

  /** @param {string} id @param {number} ms */
  function startTimer(id, ms) {
    timers.get(id)?.cancel();
    timers.set(id, deps.clock.setTimer(ms, () => {
      timers.delete(id);
      if (id === 'dial20' && pendingDial !== null) { // a TCP connect that has not finished is cut at 20 s
        dialReported = true;
        pendingDial.destroy();
        pendingDial = null;
      }
      dispatch({ type: 'timer', id });
    }));
  }

  /** @param {string} id @param {Record<string, string | number>} params */
  function printEffect(id, params) {
    if (id === 'connect.offer_reverse' && term.blockOpen) return; // S197: the key line is already the last line under the code; rewriting it in place changes nothing
    if (id === 'connect.phone_prompt') promptPrinted = true;
    const line = text(id, { ...params, cmd });
    if (id === 'connect.next_step') heldNextStep = line; // after the config question, spec 4.3
    else term.print(line);
  }

  // ------------------------------------------------------------------------------------------------ store, install, link test

  /** The one atomic write of key and record, then the private copy, then the link test may start. @param {PairingFile} pairing */
  async function persist(pairing) {
    record = pairing;
    try {
      await store.add(pairing);
    } catch {
      dispatch({ type: 'store_done', ok: false });
      return;
    }
    try {
      // every printed <cmd> points at the private copy, so it exists before the first text that names a command
      const copy = await installPrivateCopy(deps, store);
      privateBinPath = copy.binPath;
    } catch (error) {
      privateBinPath = null; // the pairing is stored and works; only the setup line cannot be offered
      copyError = error;
    }
    dispatch({ type: 'store_done', ok: true });
  }

  /** The first dial of the new pairing: TLS up and `ready`, within 10 s, no wait for an approval (spec 2.4c). @param {PairingFile} pairing */
  async function runLinkTest(pairing) {
    /** @type {HelperEvent} */ let result = { type: 'link_test', ok: false, cause: 'dial' };
    try {
      const socket = await pinnedDial(deps, {
        host: pairing.host, port: pairing.port, certPem: pairing.certPem, keyPem: pairing.keyPem, phoneCertPem: pairing.phoneCertPem, pin: unb64u(pairing.fpP),
      });
      const link = await openLink(deps, socket, {
        helperVersion: C.helperVersion, clientLabel: '', onNotice: (id) => term.printErr(text(id)), waitForApproval: false,
      });
      link.close();
      result = { type: 'link_test', ok: true };
    } catch (error) {
      result = { type: 'link_test', ok: false, cause: error instanceof StowError ? error.code : 'dial' };
    }
    dispatch(result);
  }

  /**
   * The machine reached its end. A pairing that was stored gets its follow-up questions; the exit code is 0 only when the link works.
   * @param {'paired_tested' | 'paired_untested' | 'failed'} outcome
   */
  async function conclude(outcome) {
    finished = true;
    try {
      if (outcome !== 'failed' && record !== null) {
        if (outcome === 'paired_untested') await store.update(record.id, { state: 'untested' }).catch(() => {});
        await askReplacements(record);
        if (privateBinPath !== null) {
          const client = await chooseClient(deps, term, o.client);
          await offerClientConfig(deps, term, { client, binPath: privateBinPath, pairingId: record.id });
        } else {
          // S214 (b): no copy, so no config entry that could work and no restart line
          setupIncomplete = true;
          term.print(text('connect.copy_failed', { reason: diskProblem(copyError) ?? 'an unexpected error', cmd }));
        }
      }
      if (heldNextStep !== null && outcome === 'paired_tested' && !setupIncomplete) term.print(heldNextStep);
    } catch {
      // a refused or failed config question does not undo a pairing that is stored; the set-up is not complete (S214 (c))
      setupIncomplete = true;
    }
    cleanup();
    concluded(outcome === 'paired_tested' && !setupIncomplete ? EXIT.ok : EXIT.failure);
  }

  /** S37: an older pairing of a similar phone is never replaced silently. @param {PairingFile} fresh */
  async function askReplacements(fresh) {
    for (const old of store.list()) {
      if (old.id === fresh.id) continue;
      const similar = old.fpP === fresh.fpP || old.phoneLabel.toLowerCase() === fresh.phoneLabel.toLowerCase();
      if (!similar) continue;
      const answer = await term.ask(`${text('connect.replace_ask', { label: old.phoneLabel, lastUsed: shortDate(old.lastUsedAt) ?? 'never' })} `);
      if (!isYes(answer)) continue;
      const shortId = store.describe().find((d) => d.id === old.id)?.shortId ?? '';
      await store.remove(old.id);
      term.print(text('cmd.remove_done_named', { label: sanitizeLabel(old.phoneLabel), shortId })); // S185: which phone went
      term.print(text('cmd.remove_also_phone'));
    }
  }

  function cleanup() {
    finished = true;
    for (const timer of timers.values()) timer.cancel();
    timers.clear();
    closeListener();
    for (const conn of [...sockets.keys()]) destroyConn(conn);
    pendingDial?.destroy();
    pendingDial = null;
    unsubscribe.forEach((off) => off());
  }

  // ------------------------------------------------------------------------------------------------ reverse pairing

  /** The reason an address typed for reverse pairing is refused, or the address; no network call is made for a refusal (S38). @param {string} answer */
  function checkReverseAddress(answer) {
    const m = REVERSE_ADDRESS.exec(answer.trim());
    if (m === null) return 'format';
    const [, ip, portText] = m;
    const target = Number(portText);
    if (ip.split('.').some((octet) => Number(octet) > 255)) return 'format';
    const loopback = deps.allowLoopback === true && ip.startsWith('127.');
    if (!isRfc1918(ip) && !loopback) return 'public';
    if (target < C.portMin || target > C.portMax) return 'port';
    if (ip === chosen?.address) return 'own';
    const own = Object.values(deps.net.networkInterfaces()).flat().find((a) => a !== undefined && a.family === 'IPv4' && a.address === chosen?.address);
    if (own === undefined || (ipv4Number(ip) & ipv4Number(own.netmask)) !== (ipv4Number(own.address) & ipv4Number(own.netmask))) return 'subnet';
    return { host: ip, port: target };
  }

  async function askReverseAddress() {
    if (reverseAsking) return;
    reverseAsking = true;
    try {
      while (!finished && machine.state === 'REVERSE_DIAL') {
        const answer = await term.ask('> ');
        if (finished || machine.state !== 'REVERSE_DIAL') return;
        const target = checkReverseAddress(answer);
        if (typeof target === 'string') {
          term.print(text('connect.address_refused', { reason: refusalWords(target) }));
          continue;
        }
        startReverseDial(target);
        return;
      }
    } finally {
      reverseAsking = false;
    }
  }

  /** @param {{ host: string, port: number }} target */
  function startReverseDial(target) {
    term.print(text('connect.reverse_dialing'));
    dialReported = false;
    let connected = false;
    /** @param {'refused' | 'timeout'} reason */
    const failed = (reason) => {
      if (connected || dialReported) return;
      dialReported = true;
      pendingDial = null;
      dispatch({ type: 'reverse_failed', reason });
    };
    const raw = deps.net.connect({ host: target.host, port: target.port }, () => {
      // wrapped synchronously in the connect callback: waiting for other work could miss the peer's FIN (M39)
      connected = true;
      pendingDial = null;
      const tlsSocket = wrapPairingSocket(deps, raw, secureContext);
      const conn = ++connCounter;
      adopt(conn, raw, tlsSocket, 'dial', target.host);
      dispatch({ type: 'tcp_dialed', conn, address: target.host });
    });
    pendingDial = raw;
    raw.on('error', (error) => failed(/** @type {{ code?: string }} */ (error).code === 'ECONNREFUSED' ? 'refused' : 'timeout'));
    raw.once('close', () => failed('timeout'));
  }

  // ------------------------------------------------------------------------------------------------ start

  // S175: while the pairing runs a signal cancels it; once it is stored a signal ends the questions that follow, the pairing is kept.
  // S198: while the helper waits for a larger window a signal ends the wait (`stopWaiting`).
  /** @type {(() => void) | null} */ let stopWaiting = null;
  const onSignal = () => {
    if (stopWaiting !== null) stopWaiting();
    else if (finished) term.interrupt();
    else dispatch({ type: 'cancel' });
  };
  const unsubscribe = [deps.onSignal('SIGINT', onSignal), deps.onSignal('SIGTERM', onSignal)];

  const payload = machine.qrPayload(chosen.address, port);
  deps.qrSink?.(payload);
  const drawn = await windowFits(deps, term, payload, (stop) => { stopWaiting = stop; });
  stopWaiting = null;
  if (drawn === null) { // Ctrl-C while waiting: nothing stored, no code drawn
    cleanup();
    return EXIT.failure;
  }
  // S197: [hint] the code rows, then exactly three lines; the last has no line end, so nothing scrolls
  term.print(text(FIREWALL_HINT[deps.platform] ?? 'connect.firewall_hint')); // S200: said per system; `connect.firewall_hint` is the Windows text
  term.printRaw(drawn.lines);
  term.printOpen([
    text('connect.using_wifi', { ip: chosen.address, port }),
    text('connect.countdown', { seconds: Math.round(C.listenWindowMs / 1000) }),
    text('connect.offer_reverse'),
  ]);
  started = true;
  dispatch({ type: 'start' }); // the 3 minute window and the 20 s key line start when the code is on the screen

  void (async () => {
    for await (const event of term.events()) {
      if (finished) break;
      if (event.type === 'line') {
        if (promptPrinted) dispatch({ type: 'code', text: event.text }); // digits typed before the prompt are discarded
      } else if (event.type === 'key') {
        dispatch({ type: 'key_p' });
        if (machine.state === 'REVERSE_DIAL') void askReverseAddress();
      } else {
        dispatch({ type: 'cancel' }); // Ctrl-C, or the terminal closed
      }
    }
  })();

  return exit;
}

/**
 * S198: the code, once the window is big enough. A window that is too small does not end the run: the text is printed (again only when the
 * needed size changes) and the window is looked at again at every `resize` of stdout and, for a terminal that sends none, every 2 s on the
 * clock. `rows` and `columns` are read anew at each look; a missing number is 24 or 80, each on its own. `register` receives the function that
 * ends the wait (a signal); `null` is returned then. The listener and the timer are gone when this returns.
 * @param {Deps} deps
 * @param {Terminal} term
 * @param {string} payload
 * @param {(stop: () => void) => void} register
 * @returns {Promise<{ ok: true, lines: string[], margin: number } | null>}
 */
function windowFits(deps, term, payload, register) {
  const look = () => renderQr(payload, { rows: deps.stdout.rows ?? 24, columns: deps.stdout.columns ?? 80 });
  const first = look();
  if (first.ok) return Promise.resolve(first);
  return new Promise((resolve) => {
    let told = '';
    /** @type {{ cancel(): void } | null} */ let timer = null;
    /** @param {{ ok: true, lines: string[], margin: number } | null} result */
    const end = (result) => {
      timer?.cancel();
      timer = null;
      deps.stdout.off?.('resize', again);
      resolve(result);
    };
    const again = () => {
      timer?.cancel();
      timer = null;
      const now = look();
      if (now.ok) {
        end(now);
        return;
      }
      const need = `${now.needRows}x${now.needColumns}`;
      if (need !== told) {
        told = need;
        term.print(text('connect.window_too_small', { needRows: now.needRows, needColumns: now.needColumns }));
      }
      timer = deps.clock.setTimer(2000, again);
    };
    register(() => end(null));
    deps.stdout.on?.('resize', again);
    again();
  });
}

/**
 * S213: where this helper runs when a phone cannot be expected to reach its address: inside WSL (WSL_DISTRO_NAME, or "microsoft" in
 * /proc/version, read on Linux only) or over ssh (SSH_CONNECTION is not empty). WSL wins when both are true.
 * @param {Deps} deps
 * @returns {Promise<'wsl' | 'ssh' | undefined>}
 */
async function runsVia(deps) {
  if (deps.platform === 'linux') {
    if ((deps.env.WSL_DISTRO_NAME ?? '') !== '') return 'wsl';
    try {
      if (/microsoft/i.test(await deps.fs.readFile('/proc/version', 'utf8'))) return 'wsl';
    } catch {
      // no /proc/version: not WSL
    }
  }
  return (deps.env.SSH_CONNECTION ?? '') !== '' ? 'ssh' : undefined;
}

/**
 * The address the pairing listener binds: the one `selectPairingAddress` is sure of, or the one the owner picks from a numbered list.
 * @param {Deps} deps
 * @param {Terminal} term
 * @param {string | undefined} ip
 * @returns {Promise<{ address: string, iface: string } | null>}
 */
async function chooseAddress(deps, term, ip) {
  const choice = selectPairingAddress({
    interfaces: deps.net.networkInterfaces(),
    routeIp: await deps.net.routeAddress(),
    ip,
    allowLoopback: deps.allowLoopback === true,
    via: await runsVia(deps),
  });
  if (choice.kind === 'refused') {
    const found = Object.values(deps.net.networkInterfaces()).flat()
      .filter((a) => a !== undefined && a.family === 'IPv4' && !a.internal && isRfc1918(a.address)).map((a) => /** @type {{ address: string }} */ (a).address);
    term.printErr(text('connect.address_refused', { reason: refusalWords(choice.reason, { ip, found }) }));
    return null;
  }
  if (choice.kind === 'one') return { address: choice.address, iface: choice.iface };
  const list = choice.candidates.map((c) => `${c.n}) ${c.address} (${c.iface})`).join('\n');
  if (choice.note !== undefined) term.print(text(choice.note === 'wsl' ? 'connect.address_wsl' : 'connect.address_ssh')); // S213: why this address may not reach a phone
  term.print(text(choice.candidates.length === 1 ? 'connect.choose_address_one' : 'connect.choose_address', { list }));
  for (let attempt = 0; attempt < 3; attempt++) {
    const picked = choice.candidates[Number((await term.ask('> ')).trim()) - 1];
    if (picked !== undefined) return { address: picked.address, iface: picked.iface };
  }
  term.printErr(text('connect.address_refused', { reason: refusalWords('choice') }));
  return null;
}

/**
 * Binds the one address on the fixed pairing port, or on an ephemeral port when that one is busy.
 * @param {import('node:net').Server} server
 * @param {string} host
 * @returns {Promise<number>} the port that is bound
 */
function listen(server, host) {
  /** @param {number} port @returns {Promise<number>} */
  const bind = (port) => new Promise((resolve, reject) => {
    const onError = (/** @type {Error} */ error) => { server.off('listening', onListening); reject(error); };
    const onListening = () => {
      server.off('error', onError);
      const address = server.address();
      resolve(typeof address === 'object' && address !== null ? address.port : port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen({ host, port });
  });
  return bind(C.pairingPort).catch((error) => {
    // EACCES: a port in a range that Windows keeps back (Hyper-V, WSL) is refused like a busy one
    const code = /** @type {{ code?: string }} */ (error).code;
    if (code !== 'EADDRINUSE' && code !== 'EACCES') throw error;
    return bind(0);
  });
}
