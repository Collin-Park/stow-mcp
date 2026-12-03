// @ts-check
// `install`: the private copy of the package files (api-link-v1 section 7.6, 7.7, S101) and the AI client config question.
// Reads the install lines through `deps.installLines`.
import path from 'node:path';
import { C } from './constants.mjs';
import { assertSafeEntry, commandText, otherBlock, pasteBlock, renderCursorDiff, setupLine, stableNodePath, writeCursorConfig } from './config.mjs';
import { StowError } from './errors.mjs';
import { EXIT } from './exit.mjs';
import { Store, storeDir } from './store.mjs';
import { Terminal } from './terminal.mjs';
import { text } from './texts.mjs';

/** @typedef {import('./cli.mjs').Deps} Deps */
/** @typedef {'claude-code' | 'cursor' | 'claude-desktop' | 'vscode' | 'windsurf' | 'codex' | 'zed' | 'other'} ClientName */
/** @typedef {Exclude<ClientName, 'claude-code' | 'cursor' | 'other'>} PasteClientName */

/** The question of `connect` (S212): every program, in this order. @type {readonly [ClientName, string][]} */
const CLIENT_CHOICES = Object.freeze([
  ['claude-code', 'Claude Code'], ['cursor', 'Cursor'], ['claude-desktop', 'Claude Desktop'], ['vscode', 'VS Code'],
  ['windsurf', 'Windsurf'], ['codex', 'Codex'], ['zed', 'Zed'], ['other', 'Another program'],
]);

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/** @param {Deps} deps */
const pathsOf = (deps) => (deps.platform === 'win32' ? path.win32 : path.posix);

/** @param {unknown} error @param {string} code */
const hasCode = (error, code) => typeof error === 'object' && error !== null && /** @type {{ code?: unknown }} */ (error).code === code;

/**
 * Writes one file of the copy: a temp file created with `wx` and 0600, renamed over the target, so a stopped copy never leaves half a file.
 * @param {Deps} deps @param {string} target @param {Uint8Array} bytes
 */
async function writeCopyFile(deps, target, bytes) {
  const temp = `${target}.${Buffer.from(deps.randomBytes(8)).toString('hex')}.tmp`;
  const handle = await deps.fs.open(temp, 'wx', FILE_MODE);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => {});
    await deps.fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  await handle.close();
  await deps.fs.rename(temp, target);
}

/**
 * One entry of the allowlist, copied below `to`. A link in the package is not followed: the copy holds only regular files.
 * @param {Deps} deps @param {string} from @param {string} to
 */
async function copyEntry(deps, from, to) {
  const p = pathsOf(deps);
  /** @type {import('node:fs').Stats} */ let stat;
  try {
    stat = await deps.fs.lstat(from);
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return; // LICENSE may not exist
    throw error;
  }
  if (stat.isDirectory()) {
    await deps.fs.mkdir(to, { recursive: true, mode: DIR_MODE });
    for (const name of (await deps.fs.readdir(from)).sort()) await copyEntry(deps, p.join(from, name), p.join(to, name));
  } else if (stat.isFile()) {
    await writeCopyFile(deps, to, await deps.fs.readFile(from));
  }
}

/**
 * Copies the files of the package `files` allowlist (and package.json) to `<store>/app/<version>/` (0700/0600). The copy is
 * what the AI client's config runs, so a project folder can neither hijack `npx` nor plant a fake package (D8).
 * @param {Deps} deps
 * @param {Store} store
 * @returns {Promise<{ appDir: string, binPath: string }>}
 */
export async function installPrivateCopy(deps, store) {
  const p = pathsOf(deps);
  const manifest = JSON.parse(await deps.fs.readFile(p.join(deps.packageRoot, 'package.json'), 'utf8'));
  const allowlist = Array.isArray(manifest.files) ? manifest.files.filter((/** @type {unknown} */ f) => typeof f === 'string' && !f.includes('..') && !p.isAbsolute(f)) : [];
  const appDir = store.appDir(C.helperVersion);
  await deps.fs.mkdir(appDir, { recursive: true, mode: DIR_MODE });
  for (const rel of ['package.json', ...allowlist]) await copyEntry(deps, p.join(deps.packageRoot, rel), p.join(appDir, rel));
  return { appDir, binPath: p.join(appDir, 'bin', 'stow-mcp.mjs') };
}

/**
 * The absolute path of a program found in the folders of PATH, or null. Only absolute folders count, so a hostile project folder
 * named `.` or empty in PATH finds nothing. A Windows `.cmd` or `.bat` is never returned (it would need a shell).
 * @param {Deps} deps
 * @param {string} name
 * @returns {Promise<string | null>}
 */
export async function findProgram(deps, name) {
  const p = pathsOf(deps);
  const names = deps.platform === 'win32' ? [`${name}.exe`] : [name];
  for (const dir of (deps.env.PATH ?? '').split(deps.platform === 'win32' ? ';' : ':')) {
    if (dir === '' || !p.isAbsolute(dir)) continue;
    for (const candidate of names) {
      try {
        const real = await deps.fs.realpath(p.join(dir, candidate));
        if ((await deps.fs.lstat(real)).isFile()) return real;
      } catch {
        // not here
      }
    }
  }
  return null;
}

/** @param {Deps} deps @returns {Promise<ClientName[]>} the clients this computer seems to have */
async function detectClients(deps) {
  /** @type {ClientName[]} */ const found = [];
  if (await findProgram(deps, 'claude') !== null) found.push('claude-code');
  try {
    if ((await deps.fs.lstat(pathsOf(deps).join(deps.homedir, '.cursor'))).isDirectory()) found.push('cursor');
  } catch {
    // no Cursor
  }
  return found;
}

/**
 * Which client the owner uses: the flag, else detection, with a numbered question when there is a choice (spec 4.3).
 * @param {Deps} deps @param {Terminal} term @param {ClientName | undefined} wanted
 * @returns {Promise<ClientName>}
 */
export async function chooseClient(deps, term, wanted) {
  if (wanted !== undefined) return wanted;
  const found = await detectClients(deps);
  if (found.length === 1) return found[0]; // exactly one of Claude Code and Cursor: no question
  term.print(text('connect.choose_client', { list: CLIENT_CHOICES.map(([, name], i) => `${i + 1}) ${name}`).join('\n') }));
  const answer = Number((await term.ask('> ')).trim());
  return CLIENT_CHOICES[answer - 1]?.[0] ?? 'other';
}

/** @param {string} answer */
const isYes = (answer) => /^(y|yes)$/i.test(answer.trim());

/**
 * Shows the exact line or JSON for the AI client and, after a y/N, writes it: `claude mcp add` through the absolute path of
 * `claude`, or the Cursor config with a diff and a `.bak` copy. It never edits a config silently and never writes a path
 * that is relative, in an npx cache or `npx` itself (S94). A config that does not parse is never written.
 * @param {Deps} deps
 * @param {Terminal} term
 * @param {{ client: ClientName, binPath: string, pairingId: string }} o
 * @returns {Promise<void>}
 */
export async function offerClientConfig(deps, term, o) {
  const nodePath = await stableNodePath(deps); // S211: the alias that survives an upgrade of node, else process.execPath
  assertSafeEntry({ nodePath, binPath: o.binPath, platform: deps.platform });
  if (o.client !== 'claude-code' && o.client !== 'cursor' && o.client !== 'other') {
    // S212: nothing is written and nothing is started: the block, the file and the restart words
    term.print(text('connect.paste_block', pasteBlock(deps, { client: o.client, nodePath, binPath: o.binPath, pairingId: o.pairingId })));
    return;
  }
  const setup = setupLine({ client: o.client, nodePath, binPath: o.binPath, pairingId: o.pairingId });
  if (o.client === 'other') {
    term.print(text('connect.config_show', { text: setup.text }));
    term.print(text('connect.other_json', { block: otherBlock({ nodePath, binPath: o.binPath, pairingId: o.pairingId }) }));
    return;
  }
  if (o.client === 'claude-code') {
    const argv = /** @type {string[]} */ (setup.argv);
    if (!isYes(await term.ask(`${text('connect.config_ask', { text: setup.text })}\n> `))) {
      term.print(text('connect.config_declined', { text: setup.text }));
      return;
    }
    const claude = await findProgram(deps, 'claude');
    // `claude mcp add` refuses an entry that exists, so the old one is removed first; a failed remove is fine (there was none)
    if (claude !== null) await deps.spawn(claude, ['mcp', 'remove', 'stow', '--scope', 'user'], { cwd: deps.homedir });
    const result = claude === null ? null : await deps.spawn(claude, argv, { cwd: deps.homedir });
    if (result?.code === 0) term.print(text('connect.config_done'));
    else {
      term.print(text('connect.config_failed'));
      term.print(text('connect.config_show', { text: setup.text }));
    }
    return;
  }
  const configPath = pathsOf(deps).join(deps.homedir, '.cursor', 'mcp.json');
  try {
    await offerCursorConfig(deps, term, { configPath, setup });
  } catch (error) {
    // S214 (c): a config that cannot be written is told with the block to paste; a config that is not plain JSON showed the block already
    if (!(error instanceof StowError && error.code === 'usage')) {
      term.print(text('connect.config_failed'));
      term.print(text('connect.config_show', { text: setup.text }));
    }
    throw error;
  }
}

/**
 * The Cursor part of `offerClientConfig`: the diff, the y/N and the write.
 * @param {Deps} deps
 * @param {Terminal} term
 * @param {{ configPath: string, setup: { json?: object, text: string } }} o
 * @returns {Promise<void>}
 */
async function offerCursorConfig(deps, term, o) {
  const { configPath, setup } = o;
  /** @type {string | null} */ let oldText = null;
  try {
    oldText = await deps.fs.readFile(configPath, 'utf8');
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error;
  }
  const entry = /** @type {{ mcpServers: { stow: object } }} */ (setup.json).mcpServers.stow;
  let rendered;
  try {
    rendered = renderCursorDiff(oldText, entry);
  } catch (error) {
    if (!(error instanceof StowError)) throw error;
    // a config with comments or trailing commas is never rewritten: the owner pastes the JSON
    term.print(text('connect.config_show', { text: setup.text }));
    throw error;
  }
  if (!isYes(await term.ask(`${text('connect.config_ask', { text: rendered.diff })}\n> `))) {
    term.print(text('connect.config_declined', { text: setup.text }));
    return;
  }
  await writeCursorConfig(deps, { path: configPath, newText: rendered.newText });
  term.print(text('connect.config_done'));
}

/**
 * `install`: copies the package to `<store>/app/<version>/` (the update path; pairings stay) and, with `--client cursor` and an
 * existing `stow` entry, offers to point that entry at the new copy after showing the old and the new command.
 * @param {Deps} deps
 * @param {{ positionals?: string[], flags?: Record<string, string | true> }} o
 * @returns {Promise<number>}
 */
export async function installCommand(deps, o) {
  if (!deps.isTTY) {
    // S196 (X3): an agent's pipe is no terminal; refuse before the store is opened or anything is written
    const refusal = new Terminal(deps);
    try {
      refusal.print(text('install.not_terminal', { package: `${deps.installLines.name}@${deps.installLines.version}` }));
    } finally {
      refusal.close();
    }
    return EXIT.usage;
  }
  const store = await Store.open(deps, { dir: storeDir(deps), create: true });
  const { binPath } = await installPrivateCopy(deps, store);
  const term = new Terminal(deps);
  try {
    term.print(text('cmd.install_done', { version: C.helperVersion }));
    term.print(text('cmd.install_command', { cmd: commandText(await stableNodePath(deps), binPath) })); // S185: the command that `run` and the client config use
    const client = o.flags?.client;
    if (client === 'cursor') {
      const configPath = pathsOf(deps).join(deps.homedir, '.cursor', 'mcp.json');
      let doc;
      try {
        doc = JSON.parse(await deps.fs.readFile(configPath, 'utf8'));
      } catch {
        return 0; // no config, or one that is not plain JSON: nothing to rewrite
      }
      const args = doc?.mcpServers?.stow?.args;
      const at = Array.isArray(args) ? args.indexOf('--pairing') : -1;
      if (at < 0 || typeof args[at + 1] !== 'string') return 0;
      await offerClientConfig(deps, term, { client: 'cursor', binPath, pairingId: args[at + 1] });
    } else if (client !== undefined && client !== 'other') {
      const only = store.list();
      if (only.length === 1) await offerClientConfig(deps, term, { client: /** @type {ClientName} */ (client), binPath, pairingId: only[0].id });
    }
    return 0;
  } finally {
    term.close();
  }
}
