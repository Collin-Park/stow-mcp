// @ts-check
// Helper store: one file per pairing, tombstones for removed pairings (api-link-v1 section 6.3, spec 2.9, P10).
// Every disk effect goes through `deps.fs`.

import path from 'node:path';
import { unb64u } from './bytes.mjs';
import { C } from './constants.mjs';
import { shortId } from './link_crypto.mjs';
import { StowError } from './errors.mjs';

/** @typedef {import('./cli.mjs').Deps} Deps */

/**
 * @typedef {Object} PairingFile
 * @property {string} id            the PAIRING id: long id (16 hex) of fpH (spec 4.1)
 * @property {string} fpH           base64url of 32 bytes
 * @property {string} fpP           base64url of 32 bytes
 * @property {string} phoneCertPem  the phone certificate as seen in the pairing TLS (needed for `ca: [...]`)
 * @property {string} certPem       this pairing's helper identity
 * @property {string} keyPem        this pairing's helper identity (never printed, never in an error)
 * @property {string} phoneLabel    sanitized
 * @property {string} host
 * @property {number} port
 * @property {string} createdAt     ISO 8601
 * @property {string | null} lastUsedAt  ISO 8601
 * @property {'active' | 'untested'} state
 */

/** @typedef {{ root: string, source: 'copy' | 'platform' }} StoreRoot */
/** @typedef {{ n: number, id: string, shortId: string, phoneId: string, phoneLabel: string, state: string, lastUsedAt: string | null, address: string }} PairingDescription */

const TEMP_NAME_RE = /^([0-9a-f]{16})\.json\.[0-9a-f]{16}\.tmp$/;
const PAIRING_NAME_RE = /^([0-9a-f]{16})\.json$/;
const ID_RE = /^[0-9a-f]{16}$/;
const MODE_OWNER_ONLY = 0o700;
const FILE_MODE = 0o600;
/** The fields `update` may change. */
const MUTABLE_FIELDS = Object.freeze(['host', 'port', 'lastUsedAt', 'state']);
/** The fields of a record, in the order they are written. */
const RECORD_FIELDS = Object.freeze(['id', 'fpH', 'fpP', 'phoneCertPem', 'certPem', 'keyPem', 'phoneLabel', 'host', 'port', 'createdAt', 'lastUsedAt', 'state']);

/** @param {Deps} deps */
const pathsOf = (deps) => (deps.platform === 'win32' ? path.win32 : path.posix);

/**
 * The platform rule: darwin `~/Library/Application Support/stow-mcp`; linux `${XDG_STATE_HOME:-~/.local/state}/stow-mcp`;
 * win32 `%LOCALAPPDATA%\stow-mcp`; never %APPDATA%, never ~/.config.
 * @param {Deps} deps
 * @returns {string}
 */
export function storeDir(deps) {
  const p = pathsOf(deps);
  const home = (/** @type {string[]} */ ...rest) => {
    // S177: a store root is always absolute; an empty or relative home folder would put the pairings into the current folder
    if (!p.isAbsolute(deps.homedir)) throw new StowError('store_no_home', 'no usable home folder to keep the pairings in');
    return p.join(deps.homedir, ...rest);
  };
  if (deps.platform === 'darwin') return home('Library', 'Application Support', 'stow-mcp');
  if (deps.platform === 'win32') {
    const local = deps.env.LOCALAPPDATA;
    return p.join(local && p.isAbsolute(local) ? local : home('AppData', 'Local'), 'stow-mcp');
  }
  const state = deps.env.XDG_STATE_HOME;
  return p.join(state && p.isAbsolute(state) ? state : home('.local', 'state'), 'stow-mcp');
}

/** @param {unknown} error @param {string} code */
const hasCode = (error, code) => typeof error === 'object' && error !== null && /** @type {{ code?: unknown }} */ (error).code === code;

/** @param {Deps} deps @param {string} target @returns {Promise<string | null>} the real path, or null when there is none */
async function realpathOrNull(deps, target) {
  try {
    return await deps.fs.realpath(target);
  } catch (error) {
    if (hasCode(error, 'ENOENT') || hasCode(error, 'ENOTDIR')) return null;
    throw error;
  }
}

/**
 * P15, S155: when `deps.scriptPath` is `<root>/app/<version>/bin/stow-mcp.mjs` the root is three directories up
 * from the script's directory (source 'copy'); otherwise `storeDir(deps)` (source 'platform'). From a copy, when
 * `storeDir(deps)` also exists and is a different folder: throws StowError('store_root_mismatch'). The two roots are
 * compared after `deps.fs.realpath` (a symlink, or `/var` versus `/private/var`, that leads to the same folder is the same
 * root; a root that does not exist cannot mismatch).
 * @param {Deps} deps
 * @returns {Promise<StoreRoot>}
 */
export async function resolveStoreRoot(deps) {
  const p = pathsOf(deps);
  const platformRoot = storeDir(deps);
  const binDir = p.dirname(deps.scriptPath);
  const versionDir = p.dirname(binDir);
  const appDir = p.dirname(versionDir);
  const isCopy = p.basename(deps.scriptPath) === 'stow-mcp.mjs' && p.basename(binDir) === 'bin' && p.basename(appDir) === 'app';
  if (!isCopy) return { root: platformRoot, source: 'platform' };
  const root = p.dirname(appDir);
  const [copyReal, platformReal] = await Promise.all([realpathOrNull(deps, root), realpathOrNull(deps, platformRoot)]);
  if (platformReal !== null && platformReal !== (copyReal ?? root)) {
    throw Object.assign(new StowError('store_root_mismatch', 'two store folders exist'), { rootA: root, rootB: platformRoot });
  }
  return { root, source: 'copy' };
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** @param {unknown} value */
function is32ByteBase64url(value) {
  if (typeof value !== 'string') return false;
  try {
    return unb64u(value).length === C.fingerprintLength;
  } catch {
    return false;
  }
}

/**
 * Checks the shape of a pairing record. The state is checked by the caller: a record in another state is a leftover, not damage.
 * @param {unknown} value
 * @param {string | null} expectedId
 * @returns {PairingFile}
 */
function validateRecord(value, expectedId) {
  const corrupt = () => new StowError('store_corrupt', 'a pairing file is damaged');
  if (!isRecord(value)) throw corrupt();
  const r = value;
  const strings = ['phoneCertPem', 'certPem', 'keyPem', 'phoneLabel', 'host', 'createdAt', 'state'];
  const ok = typeof r.id === 'string' && ID_RE.test(r.id) && (expectedId === null || r.id === expectedId)
    && is32ByteBase64url(r.fpH) && is32ByteBase64url(r.fpP)
    && strings.every((key) => typeof r[key] === 'string')
    && typeof r.port === 'number' && Number.isInteger(r.port) && r.port >= 1 && r.port <= 65535
    && (r.lastUsedAt === null || typeof r.lastUsedAt === 'string');
  if (!ok) throw corrupt();
  return /** @type {PairingFile} */ (Object.fromEntries(RECORD_FIELDS.map((key) => [key, r[key]])));
}

/** @param {PairingFile} record @returns {boolean} */
const hasLiveState = (record) => record.state === 'active' || record.state === 'untested';

export class Store {
  #deps;
  #dir;
  #p;
  /** @type {Map<string, PairingFile>} */ #records = new Map();

  /**
   * `create`: mkdir mode 0o700. Refuses with StowError: store_too_open, store_wrong_owner, store_symlink,
   * store_corrupt. Deletes temp files older than C.tempMaxAgeMs, any pairing file that has a tombstone and every temp
   * file `<longId>.json.*.tmp` of a tombstoned id whatever its age.
   * @param {Deps} deps
   * @param {{ dir?: string, create?: boolean }} [opts]
   * @returns {Promise<Store>}
   */
  static async open(deps, opts = {}) {
    const store = new Store(deps, opts.dir ?? storeDir(deps));
    await store.#load(opts.create === true);
    return store;
  }

  /** @param {Deps} deps @param {string} dir */
  constructor(deps, dir) {
    this.#deps = deps;
    this.#dir = dir;
    this.#p = pathsOf(deps);
    /** Text ids of leftover deletions done at open. @type {string[]} */
    this.notices = [];
  }

  // ---------------------------------------------------------------------------------------------- opening

  get #pairingsDir() { return this.#p.join(this.#dir, C.pairingsDir); }
  get #removedDir() { return this.#p.join(this.#dir, C.removedDir); }
  /** @param {string} id */
  #pairingPath(id) { return this.#p.join(this.#pairingsDir, `${id}.json`); }
  /** @param {string} id */
  #tombstonePath(id) { return this.#p.join(this.#removedDir, id); }

  /** @param {boolean} create */
  async #load(create) {
    const { fs } = this.#deps;
    const rootStat = await this.#lstatOrNull(this.#dir);
    if (rootStat === null && !create) return;
    if (rootStat === null) {
      await fs.mkdir(this.#dir, { recursive: true, mode: MODE_OWNER_ONLY });
      await this.#restrictAcl();
    }
    this.#checkEntry(await this.#lstatOrThrow(this.#dir), 'dir');
    for (const sub of [this.#pairingsDir, this.#removedDir]) {
      if (create) await fs.mkdir(sub, { recursive: true, mode: MODE_OWNER_ONLY });
      const stat = await this.#lstatOrNull(sub);
      if (stat !== null) this.#checkEntry(stat, 'dir');
    }
    await this.#loadPairings();
  }

  /** On Windows mode bits mean nothing: the folder gets an ACL for the user only BEFORE any key is written (S73, S130). */
  async #restrictAcl() {
    const { platform, env, spawn } = this.#deps;
    if (platform !== 'win32') return;
    const icacls = this.#p.join(env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe');
    const user = env.USERNAME ? `${env.USERDOMAIN ? `${env.USERDOMAIN}\\` : ''}${env.USERNAME}` : '*S-1-3-4';
    const result = await spawn(icacls, [this.#dir, '/inheritance:r', '/grant:r', `${user}:(OI)(CI)F`]);
    if (result.code !== 0) throw new StowError('store_too_open', 'could not restrict the store folder to this user');
  }

  /** @param {string} target @returns {Promise<import('node:fs').Stats | null>} */
  async #lstatOrNull(target) {
    try {
      return await this.#deps.fs.lstat(target);
    } catch (error) {
      if (hasCode(error, 'ENOENT')) return null;
      throw error;
    }
  }

  /** @param {string} target */
  async #lstatOrThrow(target) {
    return this.#deps.fs.lstat(target);
  }

  /** @param {string} target @returns {Promise<boolean>} */
  async #exists(target) {
    return (await this.#lstatOrNull(target)) !== null;
  }

  /**
   * A store entry must be a real folder or file of this user that no one else can reach (S73).
   * @param {import('node:fs').Stats} stat
   * @param {'dir' | 'file'} kind
   */
  #checkEntry(stat, kind) {
    if (stat.isSymbolicLink()) throw new StowError('store_symlink', 'a store path is a symbolic link');
    if (kind === 'dir' ? !stat.isDirectory() : !stat.isFile()) throw new StowError('store_corrupt', 'a store path is not what it should be');
    if (this.#deps.platform === 'win32') return;
    if (this.#deps.uid !== null && stat.uid !== this.#deps.uid) throw new StowError('store_wrong_owner', 'a store path belongs to another user');
    if ((stat.mode & 0o077) !== 0) throw new StowError('store_too_open', 'a store path can be read by other users');
  }

  async #loadPairings() {
    const { fs, clock } = this.#deps;
    let names;
    try {
      names = await fs.readdir(this.#pairingsDir);
    } catch (error) {
      if (hasCode(error, 'ENOENT')) return;
      throw error;
    }
    for (const name of [...names].sort()) {
      const file = this.#p.join(this.#pairingsDir, name);
      const temp = TEMP_NAME_RE.exec(name);
      if (temp !== null) {
        // an updater killed after its fsync leaves a temp file that holds the key: a tombstoned id loses it at once
        const stat = await this.#lstatOrNull(file);
        if (stat === null) continue;
        if (await this.#exists(this.#tombstonePath(temp[1])) || clock.now() - stat.mtimeMs > C.tempMaxAgeMs) await fs.rm(file, { force: true });
        continue;
      }
      const match = PAIRING_NAME_RE.exec(name);
      if (match === null) continue;
      const id = match[1];
      // a `remove` of another process may unlink the file between the readdir and here: a file that is gone is a removed pairing (S153)
      const stat = await this.#lstatOrNull(file);
      if (stat === null) continue;
      this.#checkEntry(stat, 'file');
      if (await this.#exists(this.#tombstonePath(id))) {
        await fs.rm(file, { force: true });
        continue;
      }
      let text;
      try {
        text = await fs.readFile(file, 'utf8');
      } catch (error) {
        if (hasCode(error, 'ENOENT')) continue;
        throw error;
      }
      const record = this.#parseFile(text, id);
      if (!hasLiveState(record)) { // a leftover of another version or of a damaged write: it goes, key included
        await fs.rm(file, { force: true });
        this.notices.push('connect.leftover_deleted');
        continue;
      }
      this.#records.set(id, record);
    }
  }

  /** @param {string} text @param {string} id @returns {PairingFile} */
  #parseFile(text, id) {
    let doc;
    try {
      doc = JSON.parse(text);
    } catch {
      throw new StowError('store_corrupt', 'a pairing file is damaged');
    }
    if (!isRecord(doc) || doc.version !== 1) throw new StowError('store_corrupt', 'a pairing file is damaged');
    return validateRecord(doc.pairing, id);
  }

  // ---------------------------------------------------------------------------------------------- reading

  /** @returns {PairingFile[]} copies, in the numbering `list` prints */
  list() {
    const sorted = [...this.#records.values()].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : 1));
    return structuredClone(sorted);
  }

  /** What `list` prints: NO key, NO certificate. @returns {PairingDescription[]} */
  describe() {
    return this.list().map((r, i) => ({
      n: i + 1,
      id: r.id,
      shortId: shortId(unb64u(r.fpH)),
      phoneId: shortId(unb64u(r.fpP)),
      phoneLabel: r.phoneLabel,
      state: r.state,
      lastUsedAt: r.lastUsedAt,
      address: `${r.host}:${r.port}`,
    }));
  }

  /**
   * For `remove` only: '3f9a c012' (also as two argv items: pass the rest in `extra`), '3f9ac012' (the 8-hex short id),
   * the 16-hex long id, or the list number. Throws StowError unknown_id; ambiguous_id when a short id matches 2 pairings
   * (nothing is removed). No other prefix length is accepted.
   * @param {string} selector
   * @param {string[]} [extra]
   * @returns {PairingFile}
   */
  resolve(selector, extra = []) {
    const records = this.list();
    if (Store.isListNumber(selector, extra)) {
      const record = records[Number(selector) - 1];
      if (record === undefined) throw new StowError('unknown_id', 'no pairing has that number');
      return record;
    }
    if (extra.length === 0 && ID_RE.test(selector)) {
      const record = records.find((r) => r.id === selector);
      if (record === undefined) throw new StowError('unknown_id', 'no pairing has that id');
      return record;
    }
    const short = /^([0-9a-f]{4}) ?([0-9a-f]{4})$/.exec([selector, ...extra].join(' '));
    if (short === null) throw new StowError('unknown_id', 'not a pairing id');
    const matches = records.filter((r) => shortId(unb64u(r.fpH)) === `${short[1]} ${short[2]}`);
    if (matches.length === 0) throw new StowError('unknown_id', 'no pairing has that id');
    if (matches.length > 1) throw new StowError('ambiguous_id', 'more than one pairing has that short id; use the long id');
    return matches[0];
  }

  /**
   * True when `extra` is empty or absent and `selector` matches /^[1-9][0-9]{0,6}$/: a list number (at most 7 digits, so an
   * 8-hex short id never matches, not even one made only of digits). `removeCommand` asks for confirmation only then (P25).
   * @param {string} selector
   * @param {string[]} [extra]
   * @returns {boolean}
   */
  static isListNumber(selector, extra) {
    return (extra === undefined || extra.length === 0) && /^[1-9][0-9]{0,6}$/.test(selector);
  }

  // ---------------------------------------------------------------------------------------------- writing

  /** `connect` only: the ONLY call that creates a pairing. Throws StowError id_collision. @param {PairingFile} record @returns {Promise<void>} */
  async add(record) {
    const checked = validateRecord(record, null);
    if (await this.#exists(this.#pairingPath(checked.id)) || await this.#exists(this.#tombstonePath(checked.id))) {
      throw new StowError('id_collision', 'a pairing with this id exists or was removed');
    }
    await this.#writeAtomically(checked, new StowError('id_collision', 'a pairing with this id was removed'));
    this.#records.set(checked.id, checked);
  }

  /**
   * Throws StowError unknown_id when the file or the tombstone says the pairing is gone; never brings a removed pairing back.
   * @param {string} id
   * @param {Partial<Pick<PairingFile, 'host' | 'port' | 'lastUsedAt' | 'state'>>} patch
   * @returns {Promise<void>}
   */
  async update(id, patch) {
    const gone = () => {
      this.#records.delete(id);
      return new StowError('unknown_id', 'this pairing was removed');
    };
    if (!ID_RE.test(id) || await this.#exists(this.#tombstonePath(id))) throw gone();
    let text;
    try {
      text = await this.#deps.fs.readFile(this.#pairingPath(id), 'utf8'); // read fresh: another process may have written since
    } catch (error) {
      if (hasCode(error, 'ENOENT')) throw gone();
      throw error;
    }
    const current = this.#parseFile(text, id);
    const next = { ...current };
    for (const field of MUTABLE_FIELDS) {
      if (Object.hasOwn(patch, field)) /** @type {Record<string, unknown>} */ (next)[field] = /** @type {Record<string, unknown>} */ (patch)[field];
    }
    const checked = validateRecord(next, id);
    await this.#writeAtomically(checked, gone());
    this.#records.set(id, checked);
  }

  /**
   * Temp file (`wx`, 0600, fsync), rename over the pairing file, then the tombstone check: a `remove` that landed meanwhile
   * wins, the file is unlinked again and `removed` is thrown, so a removed key never comes back through a race or a crash.
   * @param {PairingFile} record
   * @param {Error} removed
   */
  async #writeAtomically(record, removed) {
    const { fs, randomBytes } = this.#deps;
    const target = this.#pairingPath(record.id);
    const temp = this.#p.join(this.#pairingsDir, `${record.id}.json.${Buffer.from(randomBytes(8)).toString('hex')}.tmp`);
    const handle = await fs.open(temp, 'wx', FILE_MODE);
    try {
      await handle.writeFile(`${JSON.stringify({ version: 1, pairing: record })}\n`);
      await handle.sync();
    } catch (error) {
      await handle.close().catch(() => {});
      await fs.rm(temp, { force: true }).catch(() => {});
      throw error;
    }
    await handle.close();
    try {
      await fs.rename(temp, target);
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => {});
      if (hasCode(error, 'ENOENT') && await this.#exists(this.#tombstonePath(record.id))) throw removed;
      throw error;
    }
    if (await this.#exists(this.#tombstonePath(record.id))) {
      await fs.rm(target, { force: true });
      throw removed;
    }
  }

  /** Creates the tombstone first, then unlinks the pairing file and every temp file of that id. @param {string} id @returns {Promise<void>} */
  async remove(id) {
    const { fs } = this.#deps;
    if (!ID_RE.test(id)) throw new StowError('unknown_id', 'not a pairing id');
    await fs.mkdir(this.#removedDir, { recursive: true, mode: MODE_OWNER_ONLY });
    try {
      const handle = await fs.open(this.#tombstonePath(id), 'wx', FILE_MODE);
      await handle.close();
    } catch (error) {
      if (!hasCode(error, 'EEXIST')) throw error;
    }
    this.#records.delete(id);
    await fs.rm(this.#pairingPath(id), { force: true });
    /** @type {string[]} */ let names = [];
    try {
      names = await fs.readdir(this.#pairingsDir);
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error;
    }
    for (const name of names) {
      if (TEMP_NAME_RE.exec(name)?.[1] === id) await fs.rm(this.#p.join(this.#pairingsDir, name), { force: true });
    }
  }

  /** `<dir>/app/<version>/` (0700/0600), the private copy target. @param {string} version @returns {string} */
  appDir(version) {
    return this.#p.join(this.#dir, 'app', version);
  }
}
