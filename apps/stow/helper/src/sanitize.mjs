// @ts-check
// Label sanitizer (api-link-v1 section 2.3, spec 2.7). Identical algorithm to the Dart `sanitizeLabel`.
import { C } from './constants.mjs';

const DISALLOWED_LABEL_CHARS = /[^\p{L}\p{Nd} ._'-]/gu;
const DISALLOWED_PROGRESS_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/gu;

/**
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
function cutCodePoints(text, max) {
  return Array.from(text).slice(0, max).join('');
}

/**
 * Keep `\p{L}`, `\p{Nd}`, space, `.`, `_`, `'`, `-`; collapse spaces; trim; cut to 32 code points; empty becomes "Unnamed".
 * @param {string} raw
 * @returns {string}
 */
export function sanitizeLabel(raw) {
  const kept = String(raw).replace(DISALLOWED_LABEL_CHARS, '').replace(/ {2,}/g, ' ').trim();
  const cut = cutCodePoints(kept, C.labelMax).trim();
  return cut === '' ? C.labelEmpty : cut;
}

/**
 * For the text of a relayed `notifications/progress` (spec 3.5; it is NOT `sanitizeLabel`): remove every code point of
 * general category Cc, Cf, Zl, Zp, Co or Cs, keep everything else, cut to 128 code points (C.progressMessageMax).
 * @param {string} raw
 * @returns {string}
 */
export function sanitizeProgress(raw) {
  return cutCodePoints(String(raw).replace(DISALLOWED_PROGRESS_CHARS, ''), C.progressMessageMax);
}
