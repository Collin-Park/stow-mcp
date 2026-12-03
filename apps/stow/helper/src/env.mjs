// @ts-check
// Environment hygiene (api-link-v1 section 6.8, S13, S94).

/** NODE_OPTIONS tokens that make `connect` and `run` refuse to start. */
export const RISKY_NODE_OPTIONS = Object.freeze([
  '--require', '-r', '--import', '--loader', '--experimental-loader', '--tls-keylog', '--inspect', '--openssl-config',
]);

/** Oldest Node version the helper accepts. */
export const MIN_NODE_VERSION = '22.0.0';

/** @param {string} version @returns {number[] | null} */
function versionParts(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  return m === null ? null : [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** @param {number[]} a @param {number[]} b @returns {boolean} a is older than b */
function isBelow(a, b) {
  for (let i = 0; i < b.length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

/**
 * The listed flag that a NODE_OPTIONS value holds, as a whole token or as `flag=value`; null when there is none. It
 * only decides what the refusal names: every non-empty value is refused (S180).
 * @param {string} value
 * @returns {string | null}
 */
function riskyFlag(value) {
  for (const token of value.split(/\s+/)) {
    const name = token.split('=')[0];
    if (RISKY_NODE_OPTIONS.includes(name)) return name;
  }
  return null;
}

/**
 * What of a NODE_OPTIONS value is shown in the refusal: control characters become spaces, at most 60 characters.
 * @param {string} value
 * @returns {string}
 */
function shown(value) {
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}

/**
 * Refuses when NODE_OPTIONS is set to anything but blanks (S180: a list of flags was bypassed by quoting, underscores
 * and flags that were not on it) or when the Node version is older than 22.0.0.
 * @param {{ env: Record<string, string | undefined>, nodeVersion: string }} o
 * @returns {{ ok: true } | { ok: false, code: 'risky_node_options' | 'node_too_old', textId: string, params: Record<string, string | number> }}
 */
export function checkEnvironment(o) {
  const options = o.env.NODE_OPTIONS ?? '';
  if (options.trim() !== '') {
    return { ok: false, code: 'risky_node_options', textId: 'env.risky_node_options', params: { flag: riskyFlag(options) ?? shown(options) } };
  }
  const have = versionParts(o.nodeVersion);
  const need = /** @type {number[]} */ (versionParts(MIN_NODE_VERSION));
  if (have === null || isBelow(have, need)) return { ok: false, code: 'node_too_old', textId: 'env.node_too_old', params: { have: o.nodeVersion, need: MIN_NODE_VERSION } };
  return { ok: true };
}
