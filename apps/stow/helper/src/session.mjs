// @ts-check
// `run`: the stdio MCP server the AI client starts (api-link-v1 section 7.5, spec 3.4 to 3.6).
// stdin lines go through the relay filter to the phone; phone lines go through it to stdout (nothing else ever reaches stdout, S53).
// Terminal texts go to stderr. The session opens no link until the first `tools/call`.

import { C } from './constants.mjs';
import { exactLine } from './config.mjs';
import { compareSemver, dialPhone, parseStrictSemver } from './dial.mjs';
import { ByteLineSplitter, RefusalReason, classifyLine } from './frames.mjs';
import { RelayFilter } from './relay.mjs';
import { sanitizeLabel } from './sanitize.mjs';
import { Terminal } from './terminal.mjs';
import { AI_INSTRUCTIONS, BYE_TEXT, DIAL_ERROR_TEXT, text } from './texts.mjs';
import { isoTimestamp } from './time.mjs';
import { buildCatalog } from './tools_catalog.mjs';

/** @typedef {import('./cli.mjs').Deps} Deps */
/** @typedef {import('./store.mjs').Store} Store */
/** @typedef {import('./store.mjs').PairingFile} PairingFile */
/** @typedef {import('./dial.mjs').PhoneLink} PhoneLink */
/** @typedef {string | number} RpcId */
/** @typedef {{ onNotice: (id: string, params?: Record<string, string | number>) => void, onApprovalWait: (waiting: boolean) => void, signal?: AbortSignal }} ConnectOptions */
/** @typedef {{ id: RpcId, kind: 'call' | 'status', line: Uint8Array | null, sent: boolean }} Request */

/** Refused stdin lines whose JSON is sound: an id can be read from them, so the AI gets an error back (S52). */
/** @type {Set<string>} */
const READABLE_REFUSALS = new Set([
  RefusalReason.bothJsonrpcAndT, RefusalReason.noType, RefusalReason.unknownType, RefusalReason.missingField,
  RefusalReason.badType, RefusalReason.badLength, RefusalReason.badValue, RefusalReason.badMethod,
]);

/** S215: the MCP versions that `initialize` echoes when the client asks for one of them; any other value gets `C.protocolVersionMcp`. */
const KNOWN_PROTOCOL_VERSIONS = Object.freeze(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
/** @param {RpcId} id @returns {string} */
const keyOf = (id) => `${typeof id}:${String(id)}`;
/** @param {unknown} value @returns {value is RpcId} */
const isId = (value) => typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
/** @param {unknown} value @returns {Uint8Array} */
const jsonBytes = (value) => Buffer.from(JSON.stringify(value));

export class RunSession {
  #deps;
  #store;
  #pairing;
  #version;
  #connect;
  #term;
  #filter;
  #catalog;
  #cmd;
  #splitter = new ByteLineSplitter({ maxLine: C.maxLine, stripTrailingCr: true, resync: true });
  /** The client's `initialize` parameters, replayed to the phone with `capabilities: {}`. @type {Record<string, unknown> | null} */ #initParams = null;
  /** Requests that wait for a link or are on the phone, in arrival order. @type {Map<string, Request>} */ #requests = new Map();
  /** @type {PhoneLink | null} */ #link = null;
  /** True while a link is up and its phone is older than `C.minApp` (P23). */ #phoneTooOld = false;
  /** The link is up but the replay of `initialize` is not answered yet. */ #initPending = false;
  /** @type {string | null} */ #initId = null;
  #helperRequests = 0;
  /** The dial in progress. @type {{ controller: AbortController, aborted: boolean } | null} */ #attempt = null;
  /** @type {{ cancel(): void } | null} */ #idleTimer = null;
  /** @type {{ cancel(): void } | null} */ #initTimer = null;
  /** `bye removed` was seen: nothing is dialed again until `connect` (S80). */ #removed = false;
  #ended = false;
  /** @type {(code: number) => void} */ #finish = () => {};
  /** @type {Promise<number>} */ #done;

  /**
   * `connect` defaults to `dialPhone`; tests pass a fake. Opens NO link at start; builds a RelayFilter from `buildCatalog(deps.toolsJson)`.
   * Version gate (P23, spec 3.6, S156): after `ready`, a strict-semver `ready.app` below `C.minApp` leaves the link up but nothing is
   * forwarded; every `tools/call` of a core tool answers `ai.update_phone`, and `stow_status` returns it as a tool result with `isError` true.
   * @param {{ deps: Deps, store: Pick<Store, 'update'>, pairing: PairingFile, version: string, connect?: (o: ConnectOptions) => Promise<PhoneLink> }} o
   */
  constructor(o) {
    this.#deps = o.deps;
    this.#store = o.store;
    this.#pairing = o.pairing;
    this.#version = o.version;
    this.#connect = o.connect ?? ((opts) => dialPhone(o.deps, {
      pairing: o.pairing,
      store: o.store,
      helperVersion: o.version,
      clientLabel: this.#clientLabel(),
      onNotice: opts.onNotice,
      onApprovalWait: opts.onApprovalWait,
      signal: opts.signal,
    }));
    this.#term = new Terminal(o.deps);
    this.#catalog = buildCatalog(o.deps.toolsJson);
    this.#filter = new RelayFilter({ clock: o.deps.clock, catalog: this.#catalog });
    this.#cmd = exactLine(o.deps, '');
    this.#done = new Promise((resolve) => { this.#finish = resolve; });
  }

  /** Resolves with the exit code when the session ends. @returns {Promise<number>} */
  get done() { return this.#done; }

  /**
   * Stdin bytes: ByteLineSplitter({ maxLine: C.maxLine, stripTrailingCr: true }) -> classifyLine(session) -> RelayFilter.fromAi.
   * A refused or non-MCP stdin line is DROPPED and never closes the phone link (S52).
   * @param {Uint8Array} chunk
   * @returns {void}
   */
  feed(chunk) {
    if (this.#ended) return;
    for (const line of this.#splitter.add(chunk)) {
      if (this.#ended) return;
      this.#fromStdin(line);
    }
  }

  /** Stdin closed: the helper exits within 1 s (S57). @returns {void} */
  end() {
    if (this.#ended) return;
    this.#ended = true;
    this.#cancelIdle();
    this.#cancelInitWait();
    this.#abortDial();
    this.#dropLink();
    this.#requests.clear();
    this.#finish(0);
  }

  // ------------------------------------------------------------------------------------------------ stdin side

  /** @param {Buffer} raw */
  #fromStdin(raw) {
    const line = classifyLine(raw, { phase: 'session' });
    /** @type {unknown} */ let json;
    if (line.kind === 'mcp') json = line.json;
    else if (line.kind === 'control' || (line.kind === 'refused' && READABLE_REFUSALS.has(line.reason))) {
      try {
        json = JSON.parse(raw.toString('utf8'));
      } catch {
        return;
      }
    } else return;
    const decision = this.#filter.fromAi(json);
    const message = /** @type {Record<string, unknown>} */ (json);
    switch (decision.action) {
      case 'drop':
        return;
      case 'reject':
        if (decision.reply !== undefined) this.#term.writeMcpLine(jsonBytes(decision.reply));
        return;
      case 'forward':
        if (message.method === 'tools/call') this.#request(/** @type {RpcId} */ (message.id), 'call', raw);
        else this.#cancel(message, raw);
        return;
      default:
        this.#local(message, decision.reply);
    }
  }

  /**
   * What the helper answers itself (spec 3.6).
   * @param {Record<string, unknown>} message
   * @param {object | undefined} reply
   */
  #local(message, reply) {
    const { method, id } = message;
    if (reply !== undefined) {
      this.#term.writeMcpLine(jsonBytes(reply));
      return;
    }
    if (method === 'initialize' && isId(id)) {
      this.#initParams = isObject(message.params) ? message.params : {};
      this.#term.writeMcpLine(jsonBytes({
        jsonrpc: '2.0',
        id,
        result: { protocolVersion: this.#askedVersion(), capabilities: { tools: {} }, serverInfo: { name: 'stow', version: this.#version }, instructions: AI_INSTRUCTIONS },
      }));
    } else if (method === 'tools/list' && isId(id)) {
      this.#term.writeMcpLine(jsonBytes({ jsonrpc: '2.0', id, result: { tools: this.#catalog.list() } }));
    } else if (method === 'server/discover' && isId(id)) {
      this.#term.writeMcpLine(jsonBytes({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }));
    } else if (method === 'tools/call' && isId(id)) {
      this.#request(id, 'status', null);
    } else if (method === 'notifications/cancelled') {
      this.#cancel(message, null);
    }
  }

  /** S215: the version the client asked for when the helper knows it, else the newest. @returns {string} */
  #askedVersion() {
    const asked = this.#initParams?.protocolVersion;
    return typeof asked === 'string' && KNOWN_PROTOCOL_VERSIONS.includes(asked) ? asked : C.protocolVersionMcp;
  }

  /**
   * A `tools/call` of a core tool (`line` is its original bytes) or of `stow_status` (`line` null).
   * @param {RpcId} id @param {'call' | 'status'} kind @param {Uint8Array | null} line
   */
  #request(id, kind, line) {
    this.#cancelIdle();
    this.#requests.set(keyOf(id), { id, kind, line, sent: false });
    if (this.#removed) {
      this.#endRequest(this.#requests.get(keyOf(id)), 'ai.phone_removed', 'ai.phone_removed');
      this.#touchIdle();
    } else if (this.#link !== null && !this.#initPending) this.#serve();
    else this.#ensureLink();
  }

  /**
   * `notifications/cancelled`: a request already on the phone passes it on; either way the request is forgotten, so the client gets no
   * reply for it (a late answer of the phone is dropped), and a dial stops when no other request waits for it (spec 3.6, S215).
   * @param {Record<string, unknown>} message @param {Uint8Array | null} line
   */
  #cancel(message, line) {
    const requestId = isObject(message.params) ? message.params.requestId : undefined;
    if (!isId(requestId)) return;
    const key = keyOf(requestId);
    const request = this.#requests.get(key);
    if (request === undefined) return;
    if (request.sent && line !== null) this.#link?.send(line); // the phone is told; the client gave up, so the call is forgotten at once (S215)
    this.#requests.delete(key);
    this.#filter.settle(requestId);
    if (![...this.#requests.values()].some((r) => !r.sent)) this.#abortDial();
    this.#touchIdle();
  }

  // ------------------------------------------------------------------------------------------------ the link

  /** @returns {string} the client name for the `open` frame: sanitized, empty when the client gave none */
  #clientLabel() {
    const info = this.#initParams?.clientInfo;
    return isObject(info) && typeof info.name === 'string' ? sanitizeLabel(info.name) : '';
  }

  #ensureLink() {
    if (this.#link !== null || this.#attempt !== null || this.#ended) return;
    const attempt = { controller: new AbortController(), aborted: false };
    this.#attempt = attempt;
    /** @type {Promise<PhoneLink>} */
    let dialed;
    try {
      dialed = this.#connect({
        onNotice: (id, params) => this.#notice(id, params),
        onApprovalWait: () => {},
        signal: attempt.controller.signal,
      });
    } catch (error) {
      dialed = Promise.reject(error);
    }
    dialed.then(
      (link) => {
        if (this.#attempt !== attempt) {
          link.close();
          return;
        }
        this.#attempt = null;
        if (attempt.aborted || this.#ended) {
          link.close();
          return;
        }
        this.#linkUp(link);
      },
      (error) => {
        if (this.#attempt !== attempt) return;
        this.#attempt = null;
        if (attempt.aborted || this.#ended) return;
        this.#dialFailed(error);
      },
    );
  }

  #abortDial() {
    const attempt = this.#attempt;
    if (attempt === null) return;
    this.#attempt = null;
    attempt.aborted = true;
    attempt.controller.abort();
  }

  /** Terminal texts of the dial go to stderr, with the private copy's `<cmd>` filled in. @param {string} id @param {Record<string, string | number>} [params] */
  #notice(id, params) {
    try {
      this.#term.printErr(text(id, { cmd: this.#cmd, ...params }));
    } catch {
      // a notice that is not in the table prints nothing
    }
  }

  /** @param {unknown} error */
  #dialFailed(error) {
    const code = isObject(error) && typeof error.code === 'string' ? error.code : '';
    const byeReason = isObject(error) && typeof error.byeReason === 'string' ? error.byeReason : null;
    /** @type {string} */ let textId = 'ai.generic';
    if (code === 'dial_closed' && byeReason !== null && Object.hasOwn(BYE_TEXT, byeReason)) textId = BYE_TEXT[/** @type {keyof typeof BYE_TEXT} */ (byeReason)];
    else if (Object.hasOwn(DIAL_ERROR_TEXT, code)) textId = DIAL_ERROR_TEXT[/** @type {keyof typeof DIAL_ERROR_TEXT} */ (code)];
    if (code === 'dial_pin' || code === 'dial_tls') this.#notice('run.handshake_failed');
    if (code === 'dial_closed') this.#byeNotice(byeReason);
    const statusText = textId === 'ai.phone_unreachable' ? 'ai.status_causes' : textId;
    this.#endRequests(() => true, textId, statusText);
  }

  /**
   * The fixed terminal text of a `bye` reason, chosen by its value (S103, S146): `removed` stops all retrying.
   * @param {string | null} reason
   */
  #byeNotice(reason) {
    if (reason === 'removed') {
      this.#removed = true;
      this.#notice('run.removed');
    } else if (reason === 'helper_too_old' || reason === 'version') {
      this.#notice('run.helper_too_old', { version: this.#version });
    }
  }

  /** S183: the store says this pairing is gone: the same as `bye removed`, and nothing is dialed again. @param {PhoneLink} link */
  #pairingGone(link) {
    if (this.#ended || this.#removed) return;
    this.#byeNotice('removed');
    if (this.#link === link) this.#dropLink();
    else link.close();
    this.#endRequests(() => true, 'ai.phone_removed', 'ai.phone_removed');
  }

  /** @param {PhoneLink} link */
  #linkUp(link) {
    this.#link = link;
    this.#phoneTooOld = false;
    link.onClose(() => {
      if (this.#link !== link) return;
      this.#dropLink(false);
      this.#endRequests(() => true, 'ai.link_lost', 'ai.link_lost');
    });
    link.onControl((frame) => {
      if (this.#link === link && frame.t === 'bye') this.#byeFromPhone(frame.reason);
    });
    link.onLine((line) => {
      if (this.#link === link) this.#fromPhone(line);
    });
    const patch = this.#pairing.state === 'untested' ? { lastUsedAt: isoTimestamp(this.#deps.clock.now()), state: /** @type {const} */ ('active') } : { lastUsedAt: isoTimestamp(this.#deps.clock.now()) };
    // a failed write must not stop the link; a pairing that the store no longer knows was removed by `remove` (S183)
    this.#store.update(this.#pairing.id, patch).catch((error) => {
      if (isObject(error) && error.code === 'unknown_id') this.#pairingGone(link);
    });
    const app = parseStrictSemver(link.ready.app);
    const min = /** @type {[number, number, number]} */ (parseStrictSemver(C.minApp));
    if (app !== null && compareSemver(app, min) < 0) {
      this.#phoneTooOld = true;
      this.#serve();
      return;
    }
    this.#replayInitialize(link);
  }

  /** Spec 3.6: the client's `initialize` with `capabilities: {}`; the answer is swallowed. @param {PhoneLink} link */
  #replayInitialize(link) {
    this.#helperRequests += 1;
    this.#initId = `${C.helperRequestIdPrefix}${this.#helperRequests}`;
    this.#initPending = true;
    const saved = this.#initParams ?? {};
    link.send(jsonBytes({
      jsonrpc: '2.0',
      id: this.#initId,
      method: 'initialize',
      params: { clientInfo: { name: 'stow-helper', version: this.#version }, ...saved, protocolVersion: C.protocolVersionMcp, capabilities: {} },
    }));
    // a phone that never answers the replay is a lost link (the keep-alive pings do not prove it answers)
    this.#initTimer = this.#deps.clock.setTimer(C.linkTestTimeoutMs, () => {
      this.#initTimer = null;
      if (this.#link !== link || !this.#initPending) return;
      this.#dropLink();
      this.#endRequests(() => true, 'ai.link_lost', 'ai.link_lost');
    });
  }

  /** @param {Uint8Array} line one line of the phone, without the 0x0A */
  #fromPhone(line) {
    /** @type {unknown} */ let json;
    try {
      json = JSON.parse(Buffer.from(line).toString('utf8'));
    } catch {
      return;
    }
    if (!isObject(json)) return;
    if (this.#initPending && json.id === this.#initId) {
      this.#initAnswered(json);
      return;
    }
    const decision = this.#filter.fromPhone(json);
    switch (decision.action) {
      case 'forward':
        this.#term.writeMcpLine(line);
        this.#answered(json);
        break;
      case 'rewrite':
        if (decision.message !== undefined) {
          this.#term.writeMcpLine(jsonBytes(decision.message));
          this.#answered(decision.message);
        }
        break;
      case 'reply':
        if (decision.reply !== undefined) this.#link?.send(jsonBytes(decision.reply));
        break;
      default:
    }
  }

  /** A response went to the AI: that request is over. @param {object} message */
  #answered(message) {
    const { id } = /** @type {{ id?: unknown }} */ (message);
    if (!isId(id) || !('result' in message || 'error' in message)) return;
    this.#requests.delete(keyOf(id));
    this.#touchIdle();
  }

  /** @param {Record<string, unknown>} json the phone's answer to the replayed `initialize` */
  #initAnswered(json) {
    this.#cancelInitWait();
    this.#initPending = false;
    const result = json.result;
    if (!isObject(result) || result.protocolVersion !== C.protocolVersionMcp) {
      this.#dropLink();
      this.#endRequests(() => true, 'ai.generic', 'ai.generic');
      return;
    }
    this.#link?.send(jsonBytes({ jsonrpc: '2.0', method: 'notifications/initialized' }));
    this.#serve();
  }

  /** The link is ready for requests: send the waiting calls in order and answer the waiting `stow_status` calls. */
  #serve() {
    const link = this.#link;
    if (link === null) return;
    for (const request of [...this.#requests.values()]) {
      if (request.sent) continue;
      if (this.#phoneTooOld) {
        this.#endRequest(request, 'ai.update_phone', 'ai.update_phone');
      } else if (request.kind === 'status') {
        this.#endRequest(request, 'ai.reachable', 'ai.reachable');
      } else if (request.line !== null) {
        request.sent = true;
        link.send(request.line);
      }
    }
    this.#touchIdle();
  }

  /** @param {string} reason */
  #byeFromPhone(reason) {
    this.#byeNotice(reason);
    this.#dropLink();
    const textId = Object.hasOwn(BYE_TEXT, reason) ? BYE_TEXT[/** @type {keyof typeof BYE_TEXT} */ (reason)] : 'ai.link_lost';
    this.#endRequests(() => true, textId, textId);
  }

  /** Our own close: the link is let go before it is closed, so its close event answers nothing. @param {boolean} [close] */
  #dropLink(close = true) {
    const link = this.#link;
    this.#link = null;
    this.#phoneTooOld = false;
    this.#initPending = false;
    this.#cancelIdle();
    this.#cancelInitWait();
    if (close) link?.close();
  }

  // ------------------------------------------------------------------------------------------------ answers

  /**
   * Ends the matching requests with a text: a JSON-RPC error for a call, a tool result with `isError` for `stow_status` (spec 3.7).
   * @param {(r: Request) => boolean} pick @param {string} callText @param {string} statusText
   */
  #endRequests(pick, callText, statusText) {
    for (const request of [...this.#requests.values()]) if (pick(request)) this.#endRequest(request, callText, statusText);
    this.#touchIdle();
  }

  /**
   * @param {Request | undefined} request @param {string} callText @param {string} statusText
   */
  #endRequest(request, callText, statusText) {
    if (request === undefined) return;
    this.#requests.delete(keyOf(request.id));
    this.#filter.settle(request.id);
    if (request.kind === 'status') {
      const textId = statusText;
      this.#term.writeMcpLine(jsonBytes({ jsonrpc: '2.0', id: request.id, result: { content: [{ type: 'text', text: text(textId, { package: this.#packageLine() }) }], isError: textId !== 'ai.reachable' } }));
    } else {
      this.#term.writeMcpLine(jsonBytes({ jsonrpc: '2.0', id: request.id, error: { code: -32000, message: text(callText, { package: this.#packageLine() }) } }));
    }
  }

  /** The package of the exact line (S196): the one place is install-lines.json, read through the deps. @returns {string} */
  #packageLine() {
    return `${this.#deps.installLines.name}@${this.#deps.installLines.version}`;
  }

  // ------------------------------------------------------------------------------------------------ timers

  #cancelIdle() {
    this.#idleTimer?.cancel();
    this.#idleTimer = null;
  }

  #cancelInitWait() {
    this.#initTimer?.cancel();
    this.#initTimer = null;
  }

  /** The link closes after 10 minutes with nothing in flight and nothing waiting; the pairing is untouched (spec 3.6). */
  #touchIdle() {
    this.#cancelIdle();
    if (this.#link === null || this.#initPending || this.#requests.size > 0 || this.#ended) return;
    this.#idleTimer = this.#deps.clock.setTimer(C.idleLinkCloseMs, () => {
      this.#idleTimer = null;
      this.#dropLink();
    });
  }
}
