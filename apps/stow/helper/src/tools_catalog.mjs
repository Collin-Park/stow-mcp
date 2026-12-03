// @ts-check
// The local tools list (api-link-v1 section 7.4, spec 3.5, P3, S150).
import { C } from './constants.mjs';
import { StowError } from './errors.mjs';
import { STATUS_TOOL } from './status_tool.mjs';

/** @typedef {import('./cli.mjs').ToolDef} ToolDef */
/** @typedef {import('./cli.mjs').ToolsJson} ToolsJson */

const MAX_FILE_BYTES = 256 * 1024;
const MAX_DESCRIPTION_BYTES = 8 * 1024;
const MAX_DEPTH = 64;
const NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const TOOL_KEYS = new Set(['name', 'title', 'description', 'inputSchema', 'outputSchema', 'annotations']);
/** S32: a control, format, line or paragraph separator, private-use or surrogate code point fails the build. */
const FORBIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/u;

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** @param {string} s @param {boolean} inDescription */
function stringIsClean(s, inDescription) {
  // a newline and a tab are allowed inside description strings only
  return !FORBIDDEN.test(inDescription ? s.replace(/[\n\t]/g, '') : s);
}

/**
 * Walks one value: every string, and every key, must pass the S32 rule.
 * @param {unknown} value @param {boolean} inDescription @param {number} depth
 * @returns {string | null} the reason it fails, or null
 */
function checkStrings(value, inDescription, depth) {
  if (depth > MAX_DEPTH) return 'nesting is too deep';
  if (typeof value === 'string') return stringIsClean(value, inDescription) ? null : 'a string holds a forbidden character';
  if (Array.isArray(value)) {
    for (const item of value) {
      const reason = checkStrings(item, false, depth + 1);
      if (reason !== null) return reason;
    }
    return null;
  }
  if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (!stringIsClean(key, false)) return 'a key holds a forbidden character';
      const reason = checkStrings(item, key === 'description' && typeof item === 'string', depth + 1);
      if (reason !== null) return reason;
    }
    return null;
  }
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return null;
  return 'a value is not JSON';
}

/**
 * The build-time checks of spec 3.5 on src/tools.json (S150).
 * @param {unknown} json
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function checkToolsJson(json) {
  /** @param {string} reason @returns {{ ok: false, reason: string }} */
  const fail = (reason) => ({ ok: false, reason });
  if (!isObject(json)) return fail('the file is not an object');
  for (const key of Object.keys(json)) if (key !== 'tools') return fail(`the file has the key ${JSON.stringify(key)}, which is not allowed`);
  if (!Array.isArray(json.tools)) return fail('tools is not an array');
  let size;
  try {
    size = Buffer.byteLength(JSON.stringify(json));
  } catch {
    return fail('the file cannot be written as JSON');
  }
  if (size > MAX_FILE_BYTES) return fail('the file is larger than 256 KiB');
  const names = new Set();
  for (const tool of json.tools) {
    if (!isObject(tool)) return fail('a tool is not an object');
    for (const key of Object.keys(tool)) if (!TOOL_KEYS.has(key)) return fail(`a tool has the key ${JSON.stringify(key).slice(0, 40)}, which is not allowed`);
    if (typeof tool.name !== 'string' || !NAME_RE.test(tool.name)) return fail('a tool name is not 1 to 64 letters, digits, underscore, dot or hyphen');
    if (tool.name === C.reservedToolName) return fail(`the name ${C.reservedToolName} is the helper's own`);
    if (names.has(tool.name)) return fail(`the tool ${tool.name} is listed twice`);
    names.add(tool.name);
    if (typeof tool.description !== 'string') return fail(`the tool ${tool.name} has no description`);
    if (Buffer.byteLength(tool.description) > MAX_DESCRIPTION_BYTES) return fail(`the description of ${tool.name} is longer than 8 KiB`);
    if (!isObject(tool.inputSchema)) return fail(`the tool ${tool.name} has no inputSchema object`);
    if (tool.title !== undefined && typeof tool.title !== 'string') return fail(`the title of ${tool.name} is not a string`);
    if (tool.outputSchema !== undefined && !isObject(tool.outputSchema)) return fail(`the outputSchema of ${tool.name} is not an object`);
    if (tool.annotations !== undefined && !isObject(tool.annotations)) return fail(`the annotations of ${tool.name} are not an object`);
  }
  for (const tool of json.tools) {
    const reason = checkStrings(tool, false, 0);
    if (reason !== null) return fail(`${reason} (tool ${String(/** @type {Record<string, unknown>} */ (tool).name)})`);
  }
  return { ok: true };
}

export class ToolsCatalog {
  /** @type {ToolDef[]} */ #tools;
  /** @type {ToolDef} */ #status;
  /** @type {Set<string>} */ #core = new Set();

  /** @param {{ tools: ToolDef[], statusTool: ToolDef }} o */
  constructor(o) {
    this.#tools = [...o.tools];
    this.#status = o.statusTool;
    for (const tool of o.tools) this.#core.add(tool.name);
  }

  /** The core tools of src/tools.json in file order, then `stow_status`; what every `tools/list` answer holds. @returns {ToolDef[]} */
  list() {
    return [...this.#tools, this.#status];
  }

  /** @param {unknown} name @returns {boolean} */
  has(name) {
    return typeof name === 'string' && (this.#core.has(name) || name === this.#status.name);
  }

  /** True for the core tools (sent to the phone); false for `stow_status` (answered by the helper alone). @param {unknown} name @returns {boolean} */
  isForwarded(name) {
    return typeof name === 'string' && this.#core.has(name);
  }
}

/**
 * Throws StowError('tools_json_invalid') when `checkToolsJson` fails.
 * @param {ToolsJson} json
 * @returns {ToolsCatalog}
 */
export function buildCatalog(json) {
  const checked = checkToolsJson(json);
  if (!checked.ok) throw new StowError('tools_json_invalid', `src/tools.json is not valid: ${checked.reason}`);
  return new ToolsCatalog({ tools: json.tools, statusTool: STATUS_TOOL });
}
