// @ts-check
// Entry point logic, the `Deps` object and exit codes (api-link-v1 section 6.1).
// `main` never calls process.exit and never reads process.* itself.

import { C } from './constants.mjs';
import { doctorCommand, listCommand, removeCommand, runCommand, setAddressCommand, uninstallCommand } from './commands.mjs';
import { runConnect } from './connect.mjs';
import { StowError, diskProblem } from './errors.mjs';
import { EXIT } from './exit.mjs';
import { installCommand } from './install.mjs';
import { Terminal } from './terminal.mjs';
import { text } from './texts.mjs';

/** @typedef {{ now(): number, setTimer(ms: number, cb: () => void): { cancel(): void } }} Clock */
/** @typedef {{ write: (chunk: string | Uint8Array) => unknown, isTTY?: boolean, columns?: number, rows?: number, on?: (event: string, cb: (...a: unknown[]) => void) => unknown, off?: (event: string, cb: (...a: unknown[]) => void) => unknown }} Writable  `on`/`off` carry the 'resize' event (S198) */
/** @typedef {{ name: string, title?: string, description: string, inputSchema: object, outputSchema?: object, annotations?: object }} ToolDef */
/** @typedef {{ tools: ToolDef[] }} ToolsJson */
/** @typedef {{ name: string, version: string, lines: string[], helpLine: string, confirmLine: string, windowsCmdNote: string }} InstallLines */
/** @typedef {{ createServer: typeof import('node:net').createServer, connect: typeof import('node:net').connect, networkInterfaces: typeof import('node:os').networkInterfaces, routeAddress: () => Promise<string | null> }} NetLike  routeAddress: UDP connect to C.routeProbeAddress ("192.0.2.1"), sends nothing; null when the OS has no route */
/** @typedef {{ connect: typeof import('node:tls').connect, createServer: typeof import('node:tls').createServer, createSecureContext: typeof import('node:tls').createSecureContext, TLSSocket: typeof import('node:tls').TLSSocket }} TlsLike */
/** @typedef {Pick<typeof import('node:fs/promises'), 'open' | 'mkdir' | 'rename' | 'readFile' | 'readdir' | 'lstat' | 'rm' | 'writeFile' | 'realpath'>} FsLike */
/** @typedef {(file: string, args: string[], opts?: { env?: Record<string, string | undefined>, cwd?: string }) => Promise<{ code: number | null, stdout: string, stderr: string }>} SpawnLike  never a shell */

/**
 * Everything the helper touches in the world, injected.
 * @typedef {Object} Deps
 * @property {AsyncIterable<Uint8Array> & { setRawMode?: (on: boolean) => unknown }} stdin
 * @property {Writable} stdout
 * @property {Writable} stderr
 * @property {boolean} isTTY                       stdin AND stdout are terminals (S33)
 * @property {Record<string, string | undefined>} env
 * @property {string} cwd
 * @property {string} homedir
 * @property {'darwin' | 'linux' | 'win32'} platform
 * @property {Clock} clock
 * @property {(n: number) => Uint8Array} randomBytes
 * @property {NetLike} net
 * @property {TlsLike} tls
 * @property {FsLike} fs
 * @property {SpawnLike} spawn
 * @property {string} hostname
 * @property {string} execPath                      process.execPath: the absolute node path for the config line and for `<cmd>` (S94, spec 3.7)
 * @property {string} scriptPath                    absolute path of the running bin/stow-mcp.mjs (`<cmd>`; `run` takes its store root from it, spec 2.9)
 * @property {string} nodeVersion                   e.g. '22.12.0' (checkEnvironment)
 * @property {number | null} uid                    process.getuid(); null on win32 (store_wrong_owner)
 * @property {string} packageRoot                   the folder that holds package.json; `install` copies the files of its `files` allowlist, read through deps.fs
 * @property {InstallLines} installLines            the content of install-lines.json (realDeps reads it with the real fs; tests inject their own)
 * @property {ToolsJson} toolsJson                  the content of src/tools.json (spec 3.5, P3)
 * @property {(signal: 'SIGINT' | 'SIGTERM', cb: () => void) => () => void} onSignal   returns an unsubscribe function
 * @property {boolean} [allowLoopback]              tests and the interop harness only; no flag, no env var and no argv sets it (S34)
 * @property {(payload: string) => void} [qrSink]   tests and the interop harness only: receives the QR payload text; `realDeps()` never sets it; the only call is in connect.mjs (S138)
 */

/** The helper version: equals C.helperVersion and package.json "version" (a test checks both). */
export const VERSION = C.helperVersion;

/**
 * Exit codes (API choice): 0 success; 1 any other failure; 2 usage error or `connect` without a terminal (S33);
 * 3 store refused (S73) or store root mismatch (S155); 4 environment refused (S13, S94 node version).
 */
export { EXIT };

/** @typedef {'connect' | 'install' | 'run' | 'list' | 'remove' | 'set-address' | 'doctor' | 'uninstall' | 'version' | 'help'} CommandName */

/** The flags of each command; a value of `true` means the flag takes a value. */
const COMMAND_FLAGS = Object.freeze({
  connect: { client: true, ip: true },
  install: { client: true },
  run: { pairing: true },
  list: {},
  remove: { local: false },
  'set-address': { pairing: true },
  doctor: { pairing: true },
  uninstall: {},
  version: {},
  help: {},
});
const CLIENTS = new Set(['claude-code', 'cursor', 'claude-desktop', 'vscode', 'windsurf', 'codex', 'zed', 'other']);

/**
 * Throws StowError('usage') on an unknown command or flag.
 * @param {string[]} argv
 * @returns {{ command: CommandName, positionals: string[], flags: Record<string, string | true> }}
 */
export function parseArgs(argv) {
  const usage = () => new StowError('usage', 'bad command line');
  const [first, ...rest] = argv;
  if (first === undefined) throw usage();
  const command = first === '--version' ? 'version' : (first === '--help' || first === '-h') ? 'help' : first;
  if (!Object.hasOwn(COMMAND_FLAGS, command)) throw usage();
  const allowed = /** @type {Record<string, boolean>} */ (COMMAND_FLAGS[/** @type {CommandName} */ (command)]);
  /** @type {string[]} */ const positionals = [];
  /** @type {Record<string, string | true>} */ const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (!Object.hasOwn(allowed, name)) throw usage();
    if (allowed[name]) {
      const value = rest[++i];
      if (value === undefined || value.startsWith('--')) throw usage();
      flags[name] = value;
    } else flags[name] = true;
  }
  if ((command === 'version' || command === 'help') && (rest.length > 0 || positionals.length > 0)) throw usage();
  if (typeof flags.client === 'string' && !CLIENTS.has(flags.client)) throw usage();
  return { command: /** @type {CommandName} */ (command), positionals, flags };
}

/** The number of words a command takes after its name: [fewest, most]. */
const POSITIONALS = Object.freeze({ connect: [0, 0], install: [0, 0], run: [0, 0], list: [0, 0], remove: [1, 2], 'set-address': [1, 1], doctor: [0, 0], uninstall: [0, 0], version: [0, 0], help: [0, 0] });

/**
 * @param {string[]} argv
 * @param {Deps} deps
 * @returns {Promise<number>} the exit code
 */
export async function main(argv, deps) {
  const term = new Terminal(deps);
  try {
    let parsed;
    try {
      parsed = parseArgs(argv);
      const [fewest, most] = POSITIONALS[parsed.command];
      if (parsed.positionals.length < fewest || parsed.positionals.length > most) throw new StowError('usage', 'bad command line');
    } catch (error) {
      if (!(error instanceof StowError) || error.code !== 'usage') throw error;
      term.printErr(text('usage.text'));
      return EXIT.usage;
    }
    switch (parsed.command) {
      case 'version':
        term.print(VERSION);
        return EXIT.ok;
      case 'help':
        term.print(text('usage.text'));
        return EXIT.ok;
      case 'connect': {
        const client = typeof parsed.flags.client === 'string' ? /** @type {import('./install.mjs').ClientName} */ (parsed.flags.client) : undefined;
        const ip = typeof parsed.flags.ip === 'string' ? parsed.flags.ip : undefined;
        return await runConnect(deps, { client, ip });
      }
      case 'install':
        return await installCommand(deps, parsed);
      case 'run':
        return await runCommand(deps, parsed);
      case 'list':
        return await listCommand(deps);
      case 'remove':
        return await removeCommand(deps, { selector: parsed.positionals[0], extra: parsed.positionals.slice(1), local: parsed.flags.local === true });
      case 'set-address':
        return await setAddressCommand(deps, parsed);
      case 'doctor':
        return await doctorCommand(deps, parsed);
      case 'uninstall':
        return await uninstallCommand(deps);
      default:
        throw new Error(`not implemented: ${parsed.command}`);
    }
  } catch (error) {
    const disk = diskProblem(error);
    if (disk !== null) { // S178: a disk or permission error of the store is a sentence, not a Node stack
      term.printErr(text('store.refused', { reason: disk }));
      return EXIT.store;
    }
    if (!(error instanceof StowError)) throw error;
    if (error.code === 'store_root_mismatch') {
      const { rootA, rootB } = /** @type {{ rootA?: string, rootB?: string }} */ (error);
      term.printErr(text('store.root_mismatch', { rootA: rootA ?? '', rootB: rootB ?? '' }));
      return EXIT.store;
    }
    if (error.code.startsWith('store_')) {
      term.printErr(text('store.refused', { reason: error.message }));
      return EXIT.store;
    }
    term.printErr(error.message);
    return EXIT.failure;
  } finally {
    term.close();
  }
}
