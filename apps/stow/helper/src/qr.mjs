// @ts-check
// QR payload and terminal rendering (api-link-v1 section 6.5, spec 2.1, S33, S93, S135, S138).
// The payload text never appears in any output other than into `renderQr`.
import { b64u } from './bytes.mjs';
import { C } from './constants.mjs';
import { encode } from './vendor/uqr.mjs';

/** @typedef {import('./bytes.mjs').Bytes} Bytes */

const MIN_MARGIN = 2;
const IPV4_RE = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/;
// explicit colours: black modules on a white background, so a dark terminal theme cannot invert the code
// 256-colour codes 16 (black) and 231 (white): fixed colours that no theme changes, also in a Terminal without 24-bit colours.
const BLACK = '5;16';
const WHITE = '5;231';
const RESET = '\x1b[0m';

/**
 * Spec 2.1 payload (`STOW1|...`); throws on wrong lengths.
 * @param {Bytes} fpH
 * @param {Bytes} secret
 * @param {string} ip
 * @param {number} port
 * @returns {string}
 */
export function qrPayloadText(fpH, secret, ip, port) {
  if (fpH.length !== C.fingerprintLength) throw new RangeError('fpH must be 32 bytes');
  if (secret.length !== C.secretLength) throw new RangeError('secret must be 16 bytes');
  if (!IPV4_RE.test(ip) || ip.split('.').some((octet) => Number(octet) > 255)) throw new RangeError('ip is not a dotted IPv4 address');
  if (!Number.isInteger(port) || port < C.portMin || port > C.portMax) throw new RangeError('port is out of range');
  return `${C.qrPrefix}|${b64u(fpH)}|${b64u(secret)}|${ip}:${port}`;
}

/**
 * Vendored encoder (`src/vendor/uqr.mjs`), error-correction level L.
 * @param {string} text
 * @returns {boolean[][]}
 */
export function qrModules(text) {
  return encode(text, { ecc: 'L', border: 0 }).data;
}

/**
 * `columns = n + 2*margin`; `rows = ceil((n + 2*margin)/2) + 3` (the three lines under the code: address, countdown, key line; S197).
 * @param {number} moduleCount
 * @param {number} [margin] default 2
 * @returns {{ rows: number, columns: number }}
 */
export function neededSize(moduleCount, margin = MIN_MARGIN) {
  const columns = moduleCount + 2 * margin;
  return { rows: Math.ceil(columns / 2) + 3, columns };
}

/**
 * Two modules per cell: the background is the upper one, the lower half block the lower one (256-colour codes 16 and 231, reset at line end).
 * @param {string} text
 * @param {{ rows: number, columns: number, margin?: number }} o
 * @returns {{ ok: true, lines: string[], margin: number } | { ok: false, reason: 'window_too_small', needRows: number, needColumns: number }}
 */
export function renderQr(text, o) {
  const modules = qrModules(text);
  const margin = Math.max(MIN_MARGIN, o.margin ?? MIN_MARGIN);
  const need = neededSize(modules.length, margin);
  if (o.rows < need.rows || o.columns < need.columns) {
    return { ok: false, reason: 'window_too_small', needRows: need.rows, needColumns: need.columns };
  }
  const size = modules.length + 2 * margin;
  /** @param {number} y @param {number} x */
  const dark = (y, x) => modules[y - margin]?.[x - margin] === true;
  /** @type {string[]} */
  const lines = [];
  for (let y = 0; y < size; y += 2) {
    let line = '';
    let last = '';
    for (let x = 0; x < size; x++) {
      // The background fills the whole cell in every terminal; a glyph leaves the line spacing of the font open (white lines in
      // the default macOS Terminal, which no camera reads). So equal halves are a blank on their colour, and unequal halves are
      // the lower half block (its ink reaches the end of the cell in those fonts) on the colour of the upper half.
      const top = dark(y, x);
      const bottom = dark(y + 1, x);
      const sgr = `\x1b[48;${top ? BLACK : WHITE};38;${bottom ? BLACK : WHITE}m`;
      if (sgr !== last) line += sgr;
      last = sgr;
      line += top === bottom ? ' ' : '▄';
    }
    lines.push(line + RESET);
  }
  return { ok: true, lines, margin };
}
