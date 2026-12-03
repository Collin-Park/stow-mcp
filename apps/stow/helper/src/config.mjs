// @ts-check
// AI client config writer (api-link-v1 section 6.6, S79, S94, S101).
// Never `npx`, `@latest`, a relative path, a PATH lookup or `cmd /c`.
import path from 'node:path';
import { StowError } from './errors.mjs';
import { TEXTS } from './texts.mjs';

/** @typedef {import('./cli.mjs').Deps} Deps */

const SAFE_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;
const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;
const FILE_MODE = 0o600;

/**
 * One argument as a person can paste it: bare when it is plain, else in the quotes of its shell. A Windows path goes in double
 * quotes (cmd and PowerShell), everything else in POSIX single quotes.
 * @param {string} word
 * @returns {string}
 */
function quoteWord(word) {
  if (SAFE_WORD.test(word)) return word;
  if (WINDOWS_PATH.test(word)) return `"${word}"`;
  return `'${word.replaceAll("'", "'\\''")}'`;
}

/**
 * `<cmd>` of the printed follow-up commands (spec 3.7): the absolute path of `node` and of the running entry, each in quotes.
 * @param {string} nodePath
 * @param {string} binPath
 * @returns {string}
 */
export function commandText(nodePath, binPath) {
  /** @param {string} word */
  const quoted = (word) => (WINDOWS_PATH.test(word) ? `"${word}"` : `"${word.replace(/(["\\$`])/g, '\\$1')}"`);
  return `${quoted(nodePath)} ${quoted(binPath)}`;
}

/** The program word of the exact line, taken from the text table (S101 forbids a quoted program name in the code). */
const NPX = /** @type {RegExpExecArray} */ (/\bnpx\b/.exec(TEXTS['install.not_terminal'].wording))[0];

/**
 * The ONE place that builds a command for a PERSON (S210): `npx <name>@<version> <command>`, `npx.cmd` on win32 (it runs in cmd and in
 * PowerShell with the default policy). Built from the install lines and the platform alone. The command `''` gives the prefix that `{cmd}`
 * stands for in every terminal text.
 * @param {Pick<Deps, 'platform' | 'installLines'>} deps
 * @param {string} command
 * @returns {string}
 */
export function exactLine(deps, command) {
  const prefix = `${deps.platform === 'win32' ? `${NPX}.cmd` : NPX} ${deps.installLines.name}@${deps.installLines.version}`;
  return command === '' ? prefix : `${prefix} ${command}`;
}

const NODE_ALIAS_PREFIXES = Object.freeze(['/opt/homebrew', '/usr/local', '/home/linuxbrew/.linuxbrew']);

/**
 * The most stable path that resolves to the running node (S211): the first alias of the fixed Homebrew list (`<prefix>/opt/node*` in
 * name order, then `<prefix>/bin/node`) with the same real path as `deps.execPath`, whose real file belongs to root or to the user and is
 * not writable by group or others; else `deps.execPath`. Never throws.
 * @param {Pick<Deps, 'platform' | 'fs' | 'execPath' | 'uid'>} deps
 * @returns {Promise<string>}
 */
export async function stableNodePath(deps) {
  if (deps.platform === 'win32') return deps.execPath;
  try {
    const running = await deps.fs.realpath(deps.execPath);
    for (const prefix of NODE_ALIAS_PREFIXES) {
      /** @type {string[]} */ let names = [];
      try {
        names = (await deps.fs.readdir(path.posix.join(prefix, 'opt'))).map(String).filter((name) => name.startsWith('node')).sort();
      } catch {
        // no such folder, or one that cannot be read: its aliases are skipped
      }
      for (const alias of [...names.map((name) => path.posix.join(prefix, 'opt', name, 'bin', 'node')), path.posix.join(prefix, 'bin', 'node')]) {
        try {
          const real = await deps.fs.realpath(alias);
          if (real !== running) continue;
          const stat = await deps.fs.lstat(real);
          if (stat.isFile() && (stat.uid === 0 || stat.uid === deps.uid) && (stat.mode & 0o022) === 0) return alias;
        } catch {
          // an alias that is not there is skipped
        }
      }
    }
  } catch {
    // the running node cannot be resolved: its own path stays
  }
  return deps.execPath;
}

/** The AI programs that Stow prints a block for but does not write (S212): the name that a person reads. */
export const PASTE_PROGRAMS = Object.freeze({ 'claude-desktop': 'Claude Desktop', vscode: 'VS Code', windsurf: 'Windsurf', codex: 'Codex', zed: 'Zed' });

/** @typedef {keyof typeof PASTE_PROGRAMS} PasteClient */

/** @param {string} word @returns {string} a TOML basic string */
const tomlString = (word) => `"${word.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/**
 * The file where a block goes on this system (S212). `APPDATA` of `deps.env`, else `<home>\AppData\Roaming`.
 * @param {Pick<Deps, 'platform' | 'homedir' | 'env'>} deps
 * @param {PasteClient} client
 * @returns {string}
 */
function pasteFile(deps, client) {
  const p = deps.platform === 'win32' ? path.win32 : path.posix;
  const home = deps.homedir;
  const appData = deps.env.APPDATA || p.join(home, 'AppData', 'Roaming');
  /** @param {string} folder @param {string} file */
  const perSystem = (folder, file) => (deps.platform === 'darwin' ? p.join(home, 'Library', 'Application Support', folder, file)
    : deps.platform === 'win32' ? p.join(appData, folder, file) : p.join(home, '.config', folder, file));
  switch (client) {
    case 'claude-desktop': return perSystem('Claude', 'claude_desktop_config.json');
    case 'vscode': return perSystem(p.join('Code', 'User'), 'mcp.json');
    case 'windsurf': return p.join(home, '.codeium', 'windsurf', 'mcp_config.json');
    case 'codex': return p.join(home, '.codex', 'config.toml');
    default: return deps.platform === 'win32' ? p.join(appData, 'Zed', 'settings.json') : p.join(home, '.config', 'zed', 'settings.json');
  }
}

/**
 * What a person pastes for a program that Stow does not write for (S212): the program name, the file on this system and the block.
 * @param {Pick<Deps, 'platform' | 'homedir' | 'env'>} deps
 * @param {{ client: PasteClient, nodePath: string, binPath: string, pairingId: string }} o
 * @returns {{ program: string, file: string, block: string }}
 */
export function pasteBlock(deps, o) {
  const args = [o.binPath, 'run', '--pairing', o.pairingId];
  const json = (/** @type {object} */ doc) => JSON.stringify(doc, null, 2);
  /** @type {string} */ let block;
  if (o.client === 'vscode') block = json({ servers: { stow: { type: 'stdio', command: o.nodePath, args } } });
  else if (o.client === 'zed') block = json({ context_servers: { stow: { source: 'custom', command: o.nodePath, args } } });
  else if (o.client === 'codex') block = `[mcp_servers.stow]\ncommand = ${tomlString(o.nodePath)}\nargs = [${args.map(tomlString).join(', ')}]`;
  else block = json({ mcpServers: { stow: { command: o.nodePath, args } } });
  return { program: PASTE_PROGRAMS[o.client], file: pasteFile(deps, o.client), block };
}

/**
 * The `other` block: the entry as JSON for a program that reads a list called mcpServers.
 * @param {{ nodePath: string, binPath: string, pairingId: string }} o
 * @returns {string}
 */
export function otherBlock(o) {
  return JSON.stringify({ mcpServers: { stow: { command: o.nodePath, args: [o.binPath, 'run', '--pairing', o.pairingId] } } }, null, 2);
}

/**
 * claude-code: argv = ['mcp','add','--transport','stdio','--scope','user','stow','--', nodePath, binPath, 'run','--pairing', pairingId];
 * cursor: json = { mcpServers: { stow: { type: 'stdio', command: nodePath, args: [binPath, 'run', '--pairing', pairingId] } } };
 * other: the same command line as text.
 * @param {{ client: 'claude-code' | 'cursor' | 'other', nodePath: string, binPath: string, pairingId: string }} o
 * @returns {{ argv?: string[], json?: object, text: string }}
 */
export function setupLine(o) {
  const runArgs = [o.binPath, 'run', '--pairing', o.pairingId];
  if (o.client === 'claude-code') {
    const argv = ['mcp', 'add', '--transport', 'stdio', '--scope', 'user', 'stow', '--', o.nodePath, ...runArgs];
    return { argv, text: ['claude', ...argv].map(quoteWord).join(' ') };
  }
  if (o.client === 'cursor') {
    const json = { mcpServers: { stow: { type: 'stdio', command: o.nodePath, args: runArgs } } };
    return { json, text: JSON.stringify(json, null, 2) };
  }
  return { text: [o.nodePath, ...runArgs].map(quoteWord).join(' ') };
}

/** @param {string} value @param {string} platform */
function isAbsoluteFor(value, platform) {
  return platform === 'win32' ? WINDOWS_PATH.test(value) : path.posix.isAbsolute(value);
}

/**
 * Throws StowError config_relative_path | config_npx_cache | config_uses_npx.
 * @param {{ nodePath: string, binPath: string, platform: string }} o
 * @returns {void}
 */
export function assertSafeEntry(o) {
  for (const value of [o.nodePath, o.binPath]) {
    if (!isAbsoluteFor(value, o.platform)) throw new StowError('config_relative_path', 'the config needs absolute paths');
  }
  for (const value of [o.nodePath, o.binPath]) {
    if (value.split(/[\\/]/).includes('_npx')) throw new StowError('config_npx_cache', 'the config must not point into an npx cache');
  }
  if (/^npx(\.cmd|\.exe)?$/i.test(o.nodePath.split(/[\\/]/).pop() ?? '')) throw new StowError('config_uses_npx', 'the config must not run npx');
}

/**
 * Plain JSON of a client config, or a refusal: a config with comments or trailing commas is never rewritten (S147).
 * @param {string} text
 * @returns {{ mcpServers?: Record<string, unknown> } & Record<string, unknown>}
 */
function parseConfig(text) {
  /** @type {unknown} */ let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new StowError('usage', 'the AI client config is not plain JSON; edit it by hand');
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) throw new StowError('usage', 'the AI client config is not a JSON object');
  const servers = /** @type {Record<string, unknown>} */ (doc).mcpServers;
  if (servers !== undefined && (typeof servers !== 'object' || servers === null || Array.isArray(servers))) {
    throw new StowError('usage', 'mcpServers in the AI client config is not an object');
  }
  return /** @type {{ mcpServers?: Record<string, unknown> } & Record<string, unknown>} */ (doc);
}

/** @param {unknown} value @returns {string} */
const pretty = (value) => `${JSON.stringify(value, null, 2)}\n`;

/**
 * Preserves other servers, keeps key order, adds or replaces only `mcpServers.stow`.
 * @param {string | null} oldText
 * @param {object} entry
 * @returns {{ newText: string, diff: string }}
 */
export function renderCursorDiff(oldText, entry) {
  const doc = oldText === null ? {} : parseConfig(oldText);
  const servers = doc.mcpServers ?? {};
  const previous = Object.hasOwn(servers, 'stow') ? servers.stow : undefined;
  servers.stow = entry;
  doc.mcpServers = servers;
  const indent = (/** @type {string} */ sign, /** @type {unknown} */ value) => JSON.stringify(value, null, 2).split('\n').map((line) => `${sign} ${line}`).join('\n');
  const diff = ['mcpServers.stow:', ...(previous === undefined ? [] : [indent('-', previous)]), indent('+', entry)].join('\n');
  return { newText: pretty(doc), diff };
}

/**
 * @param {unknown} error
 * @param {string} code
 */
const hasCode = (error, code) => typeof error === 'object' && error !== null && /** @type {{ code?: unknown }} */ (error).code === code;

/**
 * Asks nothing; `.bak` copy first; atomic write; the caller already got the y/N. The config is never opened for writing in
 * place: the new text arrives by rename, through a symlink when the config is one.
 * @param {Deps} deps
 * @param {{ path: string, newText: string }} o
 * @returns {Promise<{ backupPath: string | null }>}
 */
export async function writeCursorConfig(deps, o) {
  const { fs } = deps;
  /** @type {string} */ let target = o.path;
  /** @type {string | null} */ let oldText = null;
  let mode = FILE_MODE;
  try {
    target = await fs.realpath(o.path);
    oldText = await fs.readFile(target, 'utf8');
    mode = (await fs.lstat(target)).mode & 0o777;
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error;
    oldText = null;
  }
  const dir = path.dirname(target);
  /** @type {string | null} */ let backupPath = null;
  if (oldText !== null) {
    backupPath = `${o.path}.bak`;
    await fs.rm(backupPath, { force: true });
    const backup = await fs.open(backupPath, 'wx', FILE_MODE);
    try {
      await backup.writeFile(oldText);
      await backup.sync();
    } finally {
      await backup.close();
    }
  } else {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  }
  const temp = path.join(dir, `${path.basename(target)}.${Buffer.from(deps.randomBytes(8)).toString('hex')}.tmp`);
  const handle = await fs.open(temp, 'wx', mode);
  try {
    await handle.writeFile(o.newText);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => {});
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  await handle.close();
  await fs.rename(temp, target);
  return { backupPath };
}

/**
 * Uninstall: removes only `mcpServers.stow`.
 * @param {string} oldText
 * @returns {string}
 */
export function removeCursorEntry(oldText) {
  const doc = parseConfig(oldText);
  if (doc.mcpServers !== undefined) delete doc.mcpServers.stow;
  return pretty(doc);
}

/**
 * Doctor: a project `.mcp.json` with an entry named `stow` (S101).
 * @param {string} cwd
 * @param {(path: string) => Promise<string>} readFile
 * @returns {Promise<boolean>}
 */
export async function mcpJsonWarning(cwd, readFile) {
  try {
    const doc = parseConfig(await readFile(path.join(cwd, '.mcp.json')));
    return doc.mcpServers !== undefined && Object.hasOwn(doc.mcpServers, 'stow');
  } catch {
    return false;
  }
}
