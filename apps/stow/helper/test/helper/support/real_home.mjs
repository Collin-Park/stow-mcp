// Checker v1.5: a REAL helper home for process-level tests (no fakes): a temp HOME, the helper's files copied to
// <store>/app/0.1.0 (so `run` sees a private copy), one planted pairing.
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { Store, storeDir } from '../../../src/store.mjs';
import { realDeps } from '../../../src/real_deps.mjs';
import { makeRecord } from './util.mjs';

export const HELPER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const PTY_RUN = path.join(HELPER_ROOT, 'test', 'helper', 'fixtures', 'pty_run.py');

export async function realHome({ pairings = 1, copy = true } = {}) {
  const home = mkdtempSync(path.join(os.tmpdir(), 'stow-review-'));
  const xdg = path.join(home, 'xdg-state');
  mkdirSync(xdg, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: xdg, LANG: 'C.UTF-8', TERM: 'xterm-256color' };
  const root = storeDir({ platform: process.platform, env, homedir: home });
  const records = [];
  if (pairings > 0) {
    const deps = { ...realDeps(), env, homedir: home, platform: process.platform };
    const store = await Store.open(deps, { dir: root, create: true });
    for (let i = 0; i < pairings; i++) {
      const rec = makeRecord(`real${i}`, { phoneLabel: `Phone ${i + 1}`, host: '127.0.0.1', port: 9 });
      await store.add(rec);
      records.push(rec);
    }
  }
  let script = path.join(HELPER_ROOT, 'bin', 'stow-mcp.mjs');
  if (copy) {
    const app = path.join(root, 'app', '0.1.0');
    mkdirSync(app, { recursive: true });
    for (const name of ['bin', 'src', 'package.json', 'install-lines.json']) cpSync(path.join(HELPER_ROOT, name), path.join(app, name), { recursive: true });
    script = path.join(app, 'bin', 'stow-mcp.mjs');
  }
  return { home, env, root, script, records, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

/** Runs the pty harness; returns its parsed JSON line. */
export function ptyRun(spec) {
  const r = spawnSync('python3', [PTY_RUN, JSON.stringify(spec)], { encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) throw new Error(`pty_run failed: ${r.stderr}${r.stdout}`);
  return JSON.parse(r.stdout.trim().split('\n').pop());
}

/** Starts `node script args` with pipes; helpers to read lines and wait for the exit. */
export function startNode(script, args, { env, cwd, stdio = ['pipe', 'pipe', 'pipe'] } = {}) {
  const child = spawn(process.execPath, [script, ...args], { env, cwd, stdio });
  const state = { out: '', err: '', exit: null };
  child.stdout?.on('data', (d) => { state.out += d; });
  child.stderr?.on('data', (d) => { state.err += d; });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => { state.exit = { code, signal }; resolve(state.exit); }));
  return { child, state, exited };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(fn, ms, label) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await sleep(20); }
  throw new Error(`timed out: ${label}`);
}
export { writeFileSync };
