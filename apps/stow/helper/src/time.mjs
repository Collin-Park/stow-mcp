// @ts-check
// Time formatting. The helper reads time only through the injected clock; this turns its milliseconds into the text of a record.

/**
 * ISO 8601 text of a time given in milliseconds since the epoch.
 * @param {number} ms
 * @returns {string}
 */
export function isoTimestamp(ms) {
  return new Date(ms).toISOString();
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * "12 Nov" from an ISO 8601 text such as 2026-11-12T08:00:00.000Z, for the question that names an older pairing; null when it is not one.
 * @param {string | null} iso
 * @returns {string | null}
 */
export function shortDate(iso) {
  const m = iso === null ? null : /^\d{4}-(\d{2})-(\d{2})T/.exec(iso);
  if (m === null) return null;
  const month = MONTHS[Number(m[1]) - 1];
  return month === undefined ? null : `${Number(m[2])} ${month}`;
}
