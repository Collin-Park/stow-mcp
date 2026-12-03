// @ts-check
// Error type of the helper (api-link-v1 section 7.8). A StowError message never
// contains key material or peer text.

export const ERROR_CODES = Object.freeze([
  'usage', 'bad_base64url', 'unknown_text', 'store_too_open', 'store_wrong_owner', 'store_symlink',
  'store_corrupt', 'run_location', 'store_root_mismatch', 'tools_json_invalid', 'text_param',
  'unknown_id', 'ambiguous_id', 'id_collision', 'no_pairings', 'need_pairing', 'config_relative_path',
  'config_npx_cache', 'config_uses_npx', 'not_terminal', 'env_refused', 'address_refused',
  'dial_refused', 'dial_unreachable', 'dial_timeout', 'dial_pin', 'dial_tls', 'dial_closed', 'dial_no_ready',
  'link_protocol', 'removed', 'terminal_raw_refused',
]);

export class StowError extends Error {
  /**
   * @param {string} code one of ERROR_CODES
   * @param {string} [message]
   */
  constructor(code, message) {
    super(message ?? code);
    this.name = 'StowError';
    /** @type {string} */
    this.code = code;
  }
}

/** What a file system error says in plain words, or null when the error is not one (it has a code and a path). @param {unknown} error @returns {string | null} */
export function diskProblem(error) {
  if (typeof error !== 'object' || error === null) return null;
  const { code, path: where } = /** @type {{ code?: unknown, path?: unknown }} */ (error);
  if (typeof code !== 'string' || !/^E[A-Z0-9]+$/.test(code) || typeof where !== 'string') return null;
  const reasons = /** @type {Record<string, string>} */ ({
    EACCES: 'permission denied', EPERM: 'permission denied', ENOSPC: 'the disk is full', EROFS: 'the disk is read-only',
    ENOENT: 'a folder is missing', ENOTDIR: 'a folder name is a file', EIO: 'the disk gave an error', EMFILE: 'too many open files',
    EDQUOT: 'the disk quota is used up',
  });
  return `${reasons[code] ?? `error ${code}`} for ${where.replace(/[\u0000-\u001f\u007f-\u009f]/g, '?')}`;
}
