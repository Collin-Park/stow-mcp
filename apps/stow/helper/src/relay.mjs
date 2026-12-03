// @ts-check
// Relay filter between the AI client and the phone (api-link-v1 section 7.4, spec 3.5, S52, S53, S64, S150, S151).
// A pure state machine: no I/O, time only through the injected clock.
import { C } from './constants.mjs';
import { sanitizeProgress } from './sanitize.mjs';
import { REASON_TEXT, text } from './texts.mjs';

/** @typedef {import('./cli.mjs').Clock} Clock */
/** @typedef {import('./tools_catalog.mjs').ToolsCatalog} ToolsCatalog */

/** @typedef {{ action: 'forward' | 'drop' | 'reject' | 'local', reply?: object }} FromAiDecision */
/** @typedef {{ action: 'forward' | 'rewrite' | 'reply' | 'drop', message?: object, reply?: object, counter?: string }} FromPhoneDecision */
/** @typedef {string | number} RpcId */

/** The requests the session answers itself before the filter sees them. */
const SESSION_METHODS = new Set(['initialize', 'server/discover', 'tools/list']);
/** S191: the most bytes of a picture the helper relays (1 MiB decoded). */
const IMAGE_BYTES_MAX = 1048576;
const PROGRESS_INTERVAL_MS = 1000 / C.progressPerSecond;

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** @param {unknown} id @returns {id is RpcId} an id a reply can carry */
const readableId = (id) => typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));

/**
 * The decoded size of standard-alphabet base64 with its padding (a length that is a multiple of 4), or null when [data] is not
 * that or decodes to no byte.
 * @param {string} data @returns {number | null}
 */
function decodedLength(data) {
  if (data.length === 0 || data.length % 4 !== 0) return null;
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  if (!/^[A-Za-z0-9+/]*$/.test(data.slice(0, data.length - padding))) return null;
  return (data.length / 4) * 3 - padding;
}

/** An id and a progress token are compared with their type: 1 is not "1". @param {RpcId} value @returns {string} */
const keyOf = (value) => `${typeof value}:${String(value)}`;

/** @param {RpcId} id @param {number} code @param {string} message @returns {object} */
const errorReply = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

/** @typedef {{ token: string | null, lastProgressAt: number | null, progressSent: number }} Outstanding */

export class RelayFilter {
  #clock;
  #catalog;
  /** Requests sent (or about to be sent) to the phone, by id key. @type {Map<string, Outstanding>} */ #outstanding = new Map();
  /** Progress token key -> id key. @type {Map<string, string>} */ #tokens = new Map();
  /** `stow_status` requests the helper answers itself. @type {Set<string>} */ #status = new Set();

  /** @param {{ clock: Clock, catalog: ToolsCatalog }} o */
  constructor(o) {
    this.#clock = o.clock;
    this.#catalog = o.catalog;
  }

  /**
   * The request is over (the helper answered it itself, or the link was lost): later cancels and answers for it are dropped.
   * @param {RpcId} id
   * @returns {void}
   */
  settle(id) {
    const key = keyOf(id);
    const entry = this.#outstanding.get(key);
    if (entry?.token != null) this.#tokens.delete(entry.token);
    this.#outstanding.delete(key);
    this.#status.delete(key);
  }

  /**
   * Stdin side: only objects with jsonrpc "2.0" go on; a `t` key, a batch, or an id starting with C.helperRequestIdPrefix
   * is not forwarded ('reject' carries the error reply when an id can be read, -32600; 'drop' otherwise); a `tools/call`
   * whose `params.name` is missing, not a string or not in the catalog is 'reject' with -32602 and `ai.unknown_tool`
   * (S151); a `tools/call` of `stow_status` is 'local' without `reply`; `ping` is 'local' with `reply` `{}`; another
   * request that RunSession did not answer itself is 'reject' with -32601; a notification other than
   * `notifications/initialized` and `notifications/cancelled` is 'drop'; `notifications/cancelled` is 'forward' for an id
   * already sent to the phone, 'local' without `reply` for a `stow_status` call, else 'drop' (spec 3.6).
   * It NEVER closes the phone link (S52).
   * @param {unknown} json
   * @returns {FromAiDecision}
   */
  fromAi(json) {
    if (!isObject(json)) return { action: 'drop' };
    const hasId = Object.hasOwn(json, 'id');
    const id = json.id;
    /** @param {number} code @param {string} message @returns {FromAiDecision} */
    const refuse = (code, message) => (readableId(id) ? { action: 'reject', reply: errorReply(id, code, message) } : { action: 'drop' });
    if (Object.hasOwn(json, 't') || json.jsonrpc !== '2.0') return refuse(-32600, 'Invalid Request');
    const method = json.method;
    if (typeof method !== 'string') return { action: 'drop' }; // a stray response from the AI is never forwarded
    if (!hasId) return this.#notificationFromAi(method, json);
    if (!readableId(id)) return { action: 'drop' };
    if (typeof id === 'string' && (id.startsWith(C.helperRequestIdPrefix) || id.length > C.idMax)) return refuse(-32600, 'Invalid Request');
    if (method === 'ping') return { action: 'local', reply: { jsonrpc: '2.0', id, result: {} } };
    if (SESSION_METHODS.has(method)) return { action: 'local' };
    if (method !== 'tools/call') return refuse(-32601, 'Method not found');
    return this.#toolsCall(id, json.params);
  }

  /**
   * @param {RpcId} id @param {unknown} params
   * @returns {FromAiDecision}
   */
  #toolsCall(id, params) {
    const name = isObject(params) ? params.name : undefined;
    if (!this.#catalog.has(name)) return { action: 'reject', reply: errorReply(id, -32602, text('ai.unknown_tool')) };
    const key = keyOf(id);
    if (this.#outstanding.has(key) || this.#status.has(key)) return { action: 'drop' }; // an id in use is never reused
    if (!this.#catalog.isForwarded(name)) {
      this.#status.add(key);
      return { action: 'local' };
    }
    const meta = isObject(params) && isObject(params._meta) ? params._meta : null;
    const token = meta?.progressToken;
    let tokenKey = null;
    if ((typeof token === 'string' && token.length <= C.progressMessageMax) || (typeof token === 'number' && Number.isFinite(token))) {
      const candidate = keyOf(token);
      if (!this.#tokens.has(candidate)) tokenKey = candidate;
    }
    this.#outstanding.set(key, { token: tokenKey, lastProgressAt: null, progressSent: 0 });
    if (tokenKey !== null) this.#tokens.set(tokenKey, key);
    return { action: 'forward' };
  }

  /**
   * @param {string} method @param {Record<string, unknown>} json
   * @returns {FromAiDecision}
   */
  #notificationFromAi(method, json) {
    if (method === 'notifications/initialized') return { action: 'local' };
    if (method !== 'notifications/cancelled') return { action: 'drop' };
    const requestId = isObject(json.params) ? json.params.requestId : undefined;
    if (!readableId(requestId)) return { action: 'drop' };
    const key = keyOf(requestId);
    if (this.#outstanding.has(key)) return { action: 'forward' };
    if (this.#status.has(key)) return { action: 'local' };
    return { action: 'drop' };
  }

  /**
   * Phone side: 'forward' = write the ORIGINAL line bytes plus 0x0A; 'rewrite' = serialize `message`; 'reply' = a
   * JSON-RPC message for the phone; 'drop' = counted under `counter`.
   * @param {unknown} json
   * @returns {FromPhoneDecision}
   */
  fromPhone(json) {
    /** @param {string} counter @returns {FromPhoneDecision} */
    const drop = (counter) => ({ action: 'drop', counter });
    if (!isObject(json)) return drop('malformed');
    const hasId = Object.hasOwn(json, 'id');
    const id = json.id;
    if (typeof json.method === 'string') {
      if (!hasId) return json.method === 'notifications/progress' ? this.#progress(json.params) : drop('notification');
      if (!readableId(id)) return drop('malformed');
      if (json.method === 'ping') return { action: 'reply', reply: { jsonrpc: '2.0', id, result: {} } };
      return { action: 'reply', reply: errorReply(id, -32601, 'Method not found') };
    }
    if (!readableId(id) || json.jsonrpc !== '2.0') return drop('malformed');
    const hasResult = Object.hasOwn(json, 'result');
    const hasError = Object.hasOwn(json, 'error');
    if (hasResult === hasError) return drop('malformed');
    if (typeof id === 'string' && id.startsWith(C.helperRequestIdPrefix)) return drop('helper_response');
    const key = keyOf(id);
    if (!this.#outstanding.has(key)) return drop('unknown_id');
    this.settle(id);
    if (hasResult) {
      const result = json.result;
      if (isObject(result) && result.resultType === 'input_required') {
        return { action: 'rewrite', message: errorReply(id, -32000, 'Stow does not use this') };
      }
      return this.#checkContent(id, result);
    }
    return { action: 'rewrite', message: errorReply(id, ...this.#errorOf(json.error)) };
  }

  /**
   * S191 (P46): the items of a result. `text` items pass as they are; ONE `image` item (image/jpeg, valid padded base64, 1 to 1 MiB
   * decoded) passes too; any other item, a second image or a bad image becomes an error; an image over 1 MiB becomes `ai.too_large`.
   * A result without a `content` list is not looked at.
   * @param {RpcId} id @param {unknown} result
   * @returns {FromPhoneDecision}
   */
  #checkContent(id, result) {
    if (!isObject(result) || !Array.isArray(result.content)) return { action: 'forward' };
    /** @param {string} textId @returns {FromPhoneDecision} */
    const refuse = (textId) => ({ action: 'rewrite', message: errorReply(id, -32000, text(textId)) });
    let images = 0;
    let tooLarge = false;
    for (const item of result.content) {
      if (!isObject(item)) return refuse('ai.generic');
      if (item.type === 'text') continue;
      if (item.type !== 'image' || item.mimeType !== 'image/jpeg' || typeof item.data !== 'string') return refuse('ai.generic');
      images += 1;
      const decoded = decodedLength(item.data);
      if (images > 1 || decoded === null) return refuse('ai.generic');
      if (decoded > IMAGE_BYTES_MAX) tooLarge = true;
    }
    return tooLarge ? refuse('ai.too_large') : { action: 'forward' };
  }

  /**
   * The code stays only when it is one of the allowed ones; the message is the fixed text of the reason; no data (spec 3.5 (a)).
   * @param {unknown} error
   * @returns {[number, string]}
   */
  #errorOf(error) {
    const err = isObject(error) ? error : {};
    const code = typeof err.code === 'number' && C.allowedErrorCodes.includes(err.code) ? err.code : -32000;
    const reason = isObject(err.data) && typeof err.data.reason === 'string' ? err.data.reason : null;
    let textId = 'ai.generic';
    if (reason !== null && Object.hasOwn(REASON_TEXT, reason)) textId = REASON_TEXT[/** @type {keyof typeof REASON_TEXT} */ (reason)];
    else if (err.code === -32602 && typeof err.message === 'string' && err.message.startsWith('unknown tool:')) textId = REASON_TEXT.unknown_tool;
    return [code, text(textId)];
  }

  /**
   * @param {unknown} params
   * @returns {FromPhoneDecision}
   */
  #progress(params) {
    /** @param {string} counter @returns {FromPhoneDecision} */
    const drop = (counter) => ({ action: 'drop', counter });
    if (!isObject(params)) return drop('progress_invalid');
    const token = params.progressToken;
    if (typeof token !== 'string' && typeof token !== 'number') return drop('progress_unknown');
    const owner = this.#tokens.get(keyOf(token));
    const entry = owner === undefined ? undefined : this.#outstanding.get(owner);
    if (entry === undefined) return drop('progress_unknown');
    const progress = params.progress;
    if (typeof progress !== 'number' || !Number.isFinite(progress)) return drop('progress_invalid');
    const now = this.#clock.now();
    if (entry.progressSent >= C.progressMax || (entry.lastProgressAt !== null && now - entry.lastProgressAt < PROGRESS_INTERVAL_MS)) return drop('progress_cap');
    entry.progressSent += 1;
    entry.lastProgressAt = now;
    /** @type {Record<string, unknown>} */
    const kept = { progressToken: token, progress };
    if (typeof params.total === 'number' && Number.isFinite(params.total)) kept.total = params.total;
    if (typeof params.message === 'string') kept.message = sanitizeProgress(params.message);
    return { action: 'rewrite', message: { jsonrpc: '2.0', method: 'notifications/progress', params: kept } };
  }
}
