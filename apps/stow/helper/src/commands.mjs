// @ts-check
// Commands other than `connect` (api-link-v1 section 7.6, S44, S72, S79, S101).
// There is no `trust-tools` command (P3): the tools list is compiled into the release.
import path from 'node:path';
import { unb64u } from './bytes.mjs';
import { C } from './constants.mjs';
import { exactLine, mcpJsonWarning, removeCursorEntry, writeCursorConfig } from './config.mjs';
import { DialError, dialPhone, openLink, pinnedDial } from './dial.mjs';
import { StowError } from './errors.mjs';
import { checkEnvironment } from './env.mjs';
import { EXIT } from './exit.mjs';
import { findProgram } from './install.mjs';
import { isRfc1918 } from './netinfo.mjs';
import { sanitizeLabel } from './sanitize.mjs';
import { RunSession } from './session.mjs';
import { Store, resolveStoreRoot, storeDir } from './store.mjs';
import { Terminal, releaseStdin } from './terminal.mjs';
import { text } from './texts.mjs';
import { isoTimestamp, shortDate } from './time.mjs';

/** @typedef {import('./cli.mjs').Deps} Deps */
/** @typedef {import('./store.mjs').PairingFile} PairingFile */

/** `remove` gives the phone this long to hear `bye removed` (spec 4.1: one dial, no search, no retry, inside 5 s). */
const REMOVE_BYE_WAIT_MS = 5000;
const LONG_ID = /^[0-9a-f]{16}$/;
const OCTET = '(0|[1-9][0-9]{0,2})';
const ADDRESS = new RegExp(`^${OCTET}\\.${OCTET}\\.${OCTET}\\.${OCTET}:([1-9][0-9]{0,4})$`);

/** @param {string} answer */
const isYes = (answer) => /^(y|yes)$/i.test(answer.trim());

/** `{cmd}` of every terminal text: the exact line without its command, `npx <name>@<version>` (S210). @param {Deps} deps */
const cmdOf = (deps) => exactLine(deps, '');

/** @param {unknown} error @param {string} code */
const hasCode = (error, code) => typeof error === 'object' && error !== null && /** @type {{ code?: unknown }} */ (error).code === code;

/**
 * S211: the files that an AI program starts are absolute paths; one of them that is gone is said once, with the line that repairs it.
 * Only a path that `realpath` reports as missing counts: a bare command name, an unreadable folder or a wrong guess says nothing.
 * @param {Deps} deps @param {Terminal} term @param {'claude-code' | 'cursor'} client @param {string[]} files the command first, then the copy
 */
async function reportGoneFile(deps, term, client, files) {
  const p = deps.platform === 'win32' ? path.win32 : path.posix;
  for (const file of files) {
    if (!p.isAbsolute(file)) continue;
    try {
      await deps.fs.realpath(file);
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) continue;
      term.print(text('cmd.entry_gone', { path: file.replace(/[\u0000-\u001f\u007f-\u009f]/g, '?'), line: exactLine(deps, `install --client ${client}`) }));
      return;
    }
  }
}

/**
 * After `list` and `doctor`: Claude Code (`claude mcp get stow`, only when the program is found) and Cursor (`~/.cursor/mcp.json`).
 * @param {Deps} deps @param {Terminal} term
 */
async function reportGoneEntries(deps, term) {
  const claude = await findProgram(deps, 'claude');
  if (claude !== null) {
    const got = await deps.spawn(claude, ['mcp', 'get', 'stow'], { cwd: deps.homedir }).catch(() => null);
    if (got?.code === 0) {
      const command = /^\s*Command:[ \t]*(.*?)\s*$/m.exec(got.stdout)?.[1];
      const args = /^\s*Args:[ \t]*(.*?)\s*$/m.exec(got.stdout)?.[1];
      const cut = args?.indexOf(' run --pairing ') ?? -1;
      await reportGoneFile(deps, term, 'claude-code', [command, cut >= 0 ? args?.slice(0, cut) : undefined].filter(/** @type {(f: string | undefined) => f is string} */ ((f) => typeof f === 'string' && f !== '')));
    }
  }
  try {
    const raw = await deps.fs.readFile((deps.platform === 'win32' ? path.win32 : path.posix).join(deps.homedir, '.cursor', 'mcp.json'), 'utf8');
    const entry = JSON.parse(raw)?.mcpServers?.stow;
    const files = [entry?.command, Array.isArray(entry?.args) ? entry.args[0] : undefined].filter((f) => typeof f === 'string');
    await reportGoneFile(deps, term, 'cursor', files);
  } catch {
    // no Cursor config, one that is not plain JSON, or no stow entry: nothing to say
  }
}

/**
 * Every command that reads the store takes its root from `resolveStoreRoot` (P15, S155): a copy uses its own root, and a second
 * store that exists is refused.
 * @param {Deps} deps
 * @param {{ create?: boolean }} [o]
 * @returns {Promise<{ store: Store, source: 'copy' | 'platform' }>}
 */
async function openStore(deps, o = {}) {
  const { root, source } = await resolveStoreRoot(deps);
  return { store: await Store.open(deps, { dir: root, create: o.create === true }), source };
}

/**
 * 0 pairings: StowError no_pairings; 1 and no flag: it; two or more and no flag: StowError need_pairing; `--pairing`
 * takes ONLY the 16-hex long id: anything else (a short id, a prefix, a number) is StowError unknown_id.
 * @param {Pick<Store, 'list'>} store
 * @param {string | undefined} pairingFlag
 * @returns {PairingFile}
 */
export function selectPairing(store, pairingFlag) {
  const all = store.list();
  if (all.length === 0) throw new StowError('no_pairings', 'no phone is paired');
  if (pairingFlag === undefined) {
    if (all.length > 1) throw new StowError('need_pairing', 'more than one phone is paired');
    return all[0];
  }
  const found = LONG_ID.test(pairingFlag) ? all.find((r) => r.id === pairingFlag) : undefined;
  if (found === undefined) throw new StowError('unknown_id', 'no pairing has that id');
  return found;
}

/**
 * `selectPairing` with the plain-words messages; null (after printing one) when no pairing can be chosen.
 * @param {Deps} deps @param {Terminal} term @param {Store} store @param {string | undefined} flag
 * @returns {PairingFile | null}
 */
function choosePairing(deps, term, store, flag) {
  try {
    return selectPairing(store, flag);
  } catch (error) {
    if (!(error instanceof StowError)) throw error;
    if (error.code === 'no_pairings') term.printErr(text('cmd.no_pairings', { cmd: cmdOf(deps) }));
    else if (error.code === 'need_pairing') {
      const ids = store.describe().map((d) => `${d.n}) ${sanitizeLabel(d.phoneLabel)}  ${d.id}`).join('\n');
      term.printErr(text('cmd.need_pairing', { ids }));
    } else if (error.code === 'unknown_id') term.printErr(text('cmd.remove_unknown', { cmd: cmdOf(deps) }));
    else throw error;
    return null;
  }
}

/**
 * The environment check of `run` and `doctor` (S13, S94); null when it passes.
 * @param {Deps} deps @param {Terminal} term
 * @returns {number | null}
 */
function refuseEnvironment(deps, term) {
  const environment = checkEnvironment({ env: deps.env, nodeVersion: deps.nodeVersion });
  if (environment.ok) return null;
  term.printErr(text(environment.textId, environment.params));
  return EXIT.environment;
}

/**
 * `run`.
 * @param {Deps} deps
 * @param {{ positionals: string[], flags: Record<string, string | true> }} o
 * @returns {Promise<number>}
 */
export async function runCommand(deps, o) {
  const term = new Terminal(deps);
  try {
    const refused = refuseEnvironment(deps, term);
    if (refused !== null) return refused;
    const { store, source } = await openStore(deps);
    if (source !== 'copy') {
      term.printErr(text('env.run_location', { package: `${deps.installLines.name}@${deps.installLines.version}` }));
      return EXIT.environment;
    }
    const flag = typeof o.flags.pairing === 'string' ? o.flags.pairing : undefined;
    const pairing = choosePairing(deps, term, store, flag);
    if (pairing === null) return EXIT.failure;
    const session = new RunSession({ deps, store, pairing, version: C.helperVersion });
    const stop = () => session.end();
    const off = [deps.onSignal('SIGINT', stop), deps.onSignal('SIGTERM', stop)];
    const reader = deps.stdin[Symbol.asyncIterator]();
    void (async () => {
      try {
        for (;;) {
          const step = await reader.next();
          if (step.done) break;
          session.feed(step.value);
        }
      } catch {
        // a broken stdin is a closed one
      }
      session.end();
    })();
    try {
      return await session.done;
    } finally {
      for (const unsubscribe of off) unsubscribe();
      void Promise.resolve(reader.return?.()).catch(() => {});
      releaseStdin(deps.stdin); // a pipe that the AI client keeps open must not keep the process alive (S173)
    }
  } finally {
    term.close();
  }
}

/** @param {Deps} deps @returns {Promise<number>} */
export async function listCommand(deps) {
  const term = new Terminal(deps);
  try {
    const { store } = await openStore(deps);
    const rows = store.describe();
    if (rows.length === 0) {
      term.print(text('cmd.list_empty'));
      return EXIT.ok;
    }
    term.print(text('cmd.list_header'));
    for (const r of rows) {
      const state = r.state === 'active' ? 'active' : 'not tested';
      const used = shortDate(r.lastUsedAt) ?? 'never';
      term.print(`${r.n}) ${sanitizeLabel(r.phoneLabel)}  id ${r.shortId} (${r.id})  phone ${r.phoneId}  ${r.address}  ${state}  last used ${used}`);
    }
    await reportGoneEntries(deps, term);
    return EXIT.ok;
  } finally {
    term.close();
  }
}

/**
 * ONE pinned dial to the stored address (3 s), then `open` and `bye removed`, all inside 5 s on the injected clock: no /24 search, no
 * retry. True only when the phone was told.
 * @param {Deps} deps @param {PairingFile} record
 * @returns {Promise<boolean>}
 */
async function tellPhone(deps, record) {
  /** @type {import('node:tls').TLSSocket | null} */ let socket = null;
  let late = false;
  /** @type {{ timer: { cancel(): void } | null }} */ const budgetHold = { timer: null };
  const budget = new Promise((resolve) => {
    budgetHold.timer = deps.clock.setTimer(REMOVE_BYE_WAIT_MS, () => {
      late = true;
      socket?.destroy();
      resolve(false);
    });
  });
  const attempt = (async () => {
    try {
      socket = await pinnedDial(deps, {
        host: record.host,
        port: record.port,
        certPem: record.certPem,
        keyPem: record.keyPem,
        phoneCertPem: record.phoneCertPem,
        pin: unb64u(record.fpP),
      });
      if (late) {
        socket.destroy();
        return false;
      }
      const link = await openLink(deps, socket, { helperVersion: C.helperVersion, clientLabel: '', onNotice: () => {}, waitForApproval: false });
      if (late) {
        link.close();
        return false;
      }
      await link.sayBye('removed');
      return true;
    } catch (error) {
      if (!(error instanceof DialError) && !(error instanceof StowError)) socket?.destroy();
      return false;
    }
  })();
  try {
    return /** @type {boolean} */ (await Promise.race([attempt, budget]));
  } finally {
    budgetHold.timer?.cancel();
  }
}

/**
 * A list number (`Store.isListNumber`) first asks `cmd.remove_confirm` and removes nothing unless the answer is y or yes
 * (exit 1 and `cmd.remove_cancelled` otherwise); an id never asks (P25). Reads the record, deletes the pairing and its key
 * (tombstone first), then tries 5 s to send `bye removed` with ONE pinned dial to the stored address (no /24 search, no
 * retry); `--local` sends nothing.
 * @param {Deps} deps
 * @param {{ selector: string, extra: string[], local: boolean }} o
 * @returns {Promise<number>}
 */
export async function removeCommand(deps, o) {
  const term = new Terminal(deps);
  try {
    const { store } = await openStore(deps);
    /** @type {PairingFile} */ let record;
    try {
      record = store.resolve(o.selector, o.extra);
    } catch (error) {
      if (!(error instanceof StowError)) throw error;
      if (error.code === 'unknown_id') term.printErr(text('cmd.remove_unknown', { cmd: cmdOf(deps) }));
      else if (error.code === 'ambiguous_id') term.printErr(text('cmd.remove_ambiguous', { cmd: cmdOf(deps) }));
      else throw error;
      return EXIT.failure;
    }
    if (Store.isListNumber(o.selector, o.extra)) {
      const shortId = store.describe().find((d) => d.id === record.id)?.shortId ?? '';
      const answer = await term.ask(`${text('cmd.remove_confirm', { label: sanitizeLabel(record.phoneLabel), shortId })} `);
      if (!isYes(answer)) {
        term.print(text('cmd.remove_cancelled'));
        return EXIT.failure;
      }
    }
    const shortId = store.describe().find((d) => d.id === record.id)?.shortId ?? '';
    await store.remove(record.id);
    term.print(text('cmd.remove_done'));
    term.print(text('cmd.remove_done_named', { label: sanitizeLabel(record.phoneLabel), shortId }));
    const told = o.local ? false : await tellPhone(deps, record);
    if (!told) term.print(text('cmd.remove_also_phone'));
    return EXIT.ok;
  } finally {
    term.close();
  }
}

/**
 * @param {Deps} deps
 * @param {{ positionals: string[], flags: Record<string, string | true> }} o
 * @returns {Promise<number>}
 */
export async function setAddressCommand(deps, o) {
  const term = new Terminal(deps);
  try {
    const m = ADDRESS.exec(o.positionals[0] ?? '');
    const octets = m === null ? [] : m.slice(1, 5).map(Number);
    const port = m === null ? 0 : Number(m[5]);
    if (m === null || octets.some((n) => n > 255)) {
      term.printErr(text('cmd.set_address_bad'));
      return EXIT.failure;
    }
    // S184: only a private (RFC 1918) host; a failed dial would otherwise sweep the /24 of whatever address was saved here
    if (!isRfc1918(octets.join('.'))) {
      term.printErr(text('cmd.set_address_refused', { reason: 'it is not a private network address (10.x.x.x, 172.16.x.x to 172.31.x.x or 192.168.x.x)' }));
      return EXIT.failure;
    }
    if (port < C.portMin || port > C.portMax) {
      term.printErr(text('cmd.set_address_refused', { reason: `the port must be between ${C.portMin} and ${C.portMax}` }));
      return EXIT.failure;
    }
    const { store } = await openStore(deps);
    const flag = typeof o.flags.pairing === 'string' ? o.flags.pairing : undefined;
    const pairing = choosePairing(deps, term, store, flag);
    if (pairing === null) return EXIT.failure;
    await store.update(pairing.id, { host: octets.join('.'), port });
    term.print(text('cmd.set_address_done'));
    return EXIT.ok;
  } finally {
    term.close();
  }
}

/** S182: a project file is read only when it is a regular file of at most 1 MiB (a FIFO or a device would wait for ever); a link is not followed. @param {Deps} deps @param {string} file @returns {Promise<string>} */
async function readSmallRegularFile(deps, file) {
  const stat = await deps.fs.lstat(file);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new StowError('not_plain_file', 'not a plain file');
  return deps.fs.readFile(file, 'utf8');
}

/**
 * The plain-words causes of a failed link test (spec 3.4, S71, S80, S103).
 * @param {Deps} deps @param {Terminal} term @param {unknown} error
 */
function explainFailure(deps, term, error) {
  const code = error instanceof StowError ? error.code : '';
  const bye = error instanceof DialError ? error.byeReason : null;
  const cmd = cmdOf(deps);
  if (code === 'dial_pin' || code === 'dial_tls') term.printErr(text('run.handshake_failed', { cmd }));
  else if (bye === 'removed') term.printErr(text('run.removed', { cmd }));
  else if (bye === 'helper_too_old' || bye === 'version') term.printErr(text('run.helper_too_old', { version: C.helperVersion }));
  else if (code === 'dial_no_ready') term.print(text('cmd.doctor_waiting_tap', { cmd })); // S187: the link is up; the Wi-Fi causes would be wrong advice
  else term.print(text('connect.causes'));
}

/**
 * @param {Deps} deps
 * @param {{ positionals: string[], flags: Record<string, string | true> }} o
 * @returns {Promise<number>}
 */
export async function doctorCommand(deps, o) {
  const term = new Terminal(deps);
  try {
    const refused = refuseEnvironment(deps, term);
    if (refused !== null) return refused;
    const { store } = await openStore(deps);
    const flag = typeof o.flags.pairing === 'string' ? o.flags.pairing : undefined;
    const pairing = choosePairing(deps, term, store, flag);
    if (pairing === null) return EXIT.failure;
    if (await mcpJsonWarning(deps.cwd, (file) => readSmallRegularFile(deps, file))) term.print(text('cmd.doctor_mcpjson_warning'));
    const cmd = cmdOf(deps);
    try {
      const link = await dialPhone(deps, {
        pairing,
        store,
        helperVersion: C.helperVersion,
        clientLabel: '',
        waitForApproval: false,
        onNotice: (id, params) => {
          try {
            // S187: `run.not_found` ends with "run doctor", which is where the owner already is
            term.printErr(text(id === 'run.not_found' ? 'cmd.doctor_not_found' : id, { cmd, ...params }));
          } catch {
            // a notice that is not in the table prints nothing
          }
        },
      });
      link.close();
    } catch (error) {
      if (!(error instanceof StowError)) throw error;
      explainFailure(deps, term, error);
      await reportGoneEntries(deps, term);
      return EXIT.failure;
    }
    const patch = pairing.state === 'untested' ? { lastUsedAt: isoTimestamp(deps.clock.now()), state: /** @type {const} */ ('active') } : { lastUsedAt: isoTimestamp(deps.clock.now()) };
    await store.update(pairing.id, patch).catch(() => {}); // a pairing removed meanwhile is no failure of the link
    term.print(text('cmd.doctor_ok'));
    await reportGoneEntries(deps, term);
    return EXIT.ok;
  } finally {
    term.close();
  }
}

/**
 * The AI client entries that point at Stow: the Cursor file and a registered Claude Code server. Nothing is changed here.
 * @param {Deps} deps
 * @returns {Promise<{ cursorPath: string | null, cursorText: string | null, claude: string | null }>}
 */
async function findClientEntries(deps) {
  const p = deps.platform === 'win32' ? path.win32 : path.posix;
  const cursorPath = p.join(deps.homedir, '.cursor', 'mcp.json');
  /** @type {string | null} */ let cursorText = null;
  try {
    const raw = await deps.fs.readFile(cursorPath, 'utf8');
    const servers = JSON.parse(raw)?.mcpServers;
    if (typeof servers === 'object' && servers !== null && Object.hasOwn(servers, 'stow')) cursorText = raw;
  } catch {
    // no Cursor config, or one that is not plain JSON: it is never touched
  }
  const claude = await findProgram(deps, 'claude');
  const registered = claude !== null && (await deps.spawn(claude, ['mcp', 'get', 'stow'], { cwd: deps.homedir }).catch(() => ({ code: 1 }))).code === 0;
  return { cursorPath: cursorText === null ? null : cursorPath, cursorText, claude: registered ? claude : null };
}

/** Removes store and private copy, asks [y/N] before touching the AI client config, prints `cmd.firewall_removal`. @param {Deps} deps @returns {Promise<number>} */
export async function uninstallCommand(deps) {
  const term = new Terminal(deps);
  try {
    const resolved = await resolveStoreRoot(deps);
    const p = deps.platform === 'win32' ? path.win32 : path.posix;
    // only a folder that is named like the store is ever deleted, whatever the script path says
    const root = p.basename(resolved.root) === 'stow-mcp' ? resolved.root : storeDir(deps);
    const entries = await findClientEntries(deps);
    const hadPairings = await Store.open(deps, { dir: root }).then((s) => s.list().length > 0, () => false);
    let change = false;
    const what = [
      ...(entries.cursorPath === null ? [] : [`${entries.cursorPath}: mcpServers.stow`]),
      ...(entries.claude === null ? [] : ['claude mcp remove stow --scope user']),
    ].join('\n');
    if (entries.cursorPath !== null || entries.claude !== null) {
      change = isYes(await term.ask(`${text('cmd.uninstall_config_ask', { text: what })}\n> `));
    }
    await deps.fs.rm(root, { recursive: true, force: true });
    if (change) {
      if (entries.cursorPath !== null && entries.cursorText !== null) {
        await writeCursorConfig(deps, { path: entries.cursorPath, newText: removeCursorEntry(entries.cursorText) });
      }
      if (entries.claude !== null) await deps.spawn(entries.claude, ['mcp', 'remove', 'stow', '--scope', 'user'], { cwd: deps.homedir });
      term.print(text('cmd.uninstall_config_done'));
      if (entries.cursorPath !== null) {
        const backup = `${entries.cursorPath}.bak`;
        if (await deps.fs.lstat(backup).then(() => true, () => false)) term.print(text('cmd.uninstall_backup', { path: backup }));
      }
    } else if (what !== '') {
      term.print(text('cmd.uninstall_config_left', { text: what })); // S185: what still points at Stow, named after the answer
    }
    term.print(text('cmd.uninstall_done'));
    if (hadPairings) term.print(text('cmd.remove_also_phone')); // S185: the phone still lists this computer
    term.print(text('cmd.firewall_removal'));
    return EXIT.ok;
  } finally {
    term.close();
  }
}
