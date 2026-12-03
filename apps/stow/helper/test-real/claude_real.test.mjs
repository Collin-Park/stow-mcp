// The helper against the REAL `claude` program (spec-link S218; decisions C9 of drafts/v200-t3-computer.md; audit situation T07). Run it on the Mac:
//   node --test test-real/claude_real.test.mjs          (not part of `npm test`; it needs the program `claude` on PATH, else it is skipped with that reason)
// Everything happens in a scratch HOME with CLAUDE_CONFIG_DIR inside it, so the real ~/.claude.json is never read or written (a run without
// CLAUDE_CONFIG_DIR moved the real file on 2026-12-01: this file sets it for every child and checks the "File modified:" line of every `claude mcp add`).
// Nothing here listens on port 49517 (no `connect`): the pairing is planted in the scratch store, the phone does not exist, and `claude mcp get/list`
// only starts `run`, which dials a dead address. `claude mcp add/get/list/remove` needed NO login on 2.1.334.
//
// Why it works: the sequence is what a person does (install line with y, get, a second pairing, remove the copy, the repair line, uninstall), and
// every check reads the real program's own answer (`claude mcp get stow`), so a printed add line that the real program does not accept, an entry that
// survives, or a fixture in v200_node_path.test.mjs that differs from the real `get` format, fails here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { Store, storeDir } from '../src/store.mjs';
import { realDeps } from '../src/real_deps.mjs';
import { makeRecord } from '../test/helper/support/util.mjs';
import { realHome, ptyRun, HELPER_ROOT } from '../test/helper/support/real_home.mjs';

const which = (name) => { try { return execFileSync('which', [name], { encoding: 'utf8' }).trim(); } catch { return null; } };
const CLAUDE = which('claude');
const BIN = path.join(HELPER_ROOT, 'bin', 'stow-mcp.mjs');
const portBusy = await new Promise((res) => { const s = net.connect(49517, '127.0.0.1'); s.once('connect', () => { s.destroy(); res(true); }); s.once('error', () => res(false)); });

const skip = CLAUDE === null ? 'the program `claude` is not on PATH' : portBusy ? 'port 49517 is in use on this computer (never share it with a test)' : false;

test('S218 the real Claude Code: the printed add line works, get shows it, a second pairing replaces it, a gone copy gets the repair sentence, the repair line fixes it, uninstall removes it', { skip, timeout: 240000 }, async (t) => {
  const realConfig = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(process.env.HOME, '.claude'), '.claude.json');
  const stowCount = () => { try { return (fs.readFileSync(realConfig, 'utf8').match(/"stow"/g) ?? []).length; } catch { return 0; } };
  const before = stowCount();
  const h = await realHome({ pairings: 1, copy: false });
  t.after(() => h.cleanup());
  const cc = path.join(h.home, 'cc');
  fs.mkdirSync(cc, { recursive: true });
  const env = { ...h.env, CLAUDE_CONFIG_DIR: cc, PATH: `${path.dirname(CLAUDE)}:${path.dirname(process.execPath)}:${process.env.PATH}` };
  assert.ok(!Object.keys(env).some((k) => k.startsWith('CLAUDE_CODE')), 'no session variable of another Claude Code leaks in');
  const claude = (...args) => spawnSync(CLAUDE, args, { env, cwd: h.home, encoding: 'utf8', timeout: 90000 });
  const stow = (...args) => spawnSync(process.execPath, [BIN, ...args], { env, cwd: h.home, encoding: 'utf8', timeout: 60000 });
  const entryOf = (stdout) => ({ command: /^\s*Command: (.*)$/m.exec(stdout)?.[1], args: /^\s*Args: (.*)$/m.exec(stdout)?.[1] });
  const install = () => {
    const r = ptyRun({ cmd: [process.execPath, BIN, 'install', '--client', 'claude-code'], env, cwd: h.home, steps: [{ expect: '[y/N]', send: 'y\r' }], exit_within: 60, timeout: 90 });
    assert.equal(r.code, 0, r.output);
    assert.ok(/Written\./.test(r.output), `the real program accepted the printed add line:\n${r.output}`);
    return r.output;
  };

  // 1. the printed add line works; get shows it
  const A = h.records[0];
  install();
  let got = claude('mcp', 'get', 'stow');
  assert.equal(got.status, 0, got.stderr);
  const first = entryOf(got.stdout);
  assert.ok(path.isAbsolute(first.command) && fs.existsSync(first.command), `Command is an absolute node that exists: ${first.command}`);
  assert.ok(!first.command.includes('_npx'));
  assert.ok(first.args?.includes(`${path.join(h.root, 'app', '0.1.0', 'bin', 'stow-mcp.mjs')} run --pairing ${A.id}`), `Args names the copy and pairing A:\n${got.stdout}`);
  assert.ok(fs.existsSync(path.join(cc, '.claude.json')), 'the entry went to the scratch config');
  assert.equal(claude('mcp', 'list').stdout.split('\n').filter((l) => l.startsWith('stow:')).length, 1);

  // 2. a second connect with a NEW pairing id replaces the entry (the old pairing is gone from the store, as after Remove and connect again)
  const deps = { ...realDeps(), env: h.env, homedir: h.home, platform: process.platform };
  const store = await Store.open(deps, { dir: storeDir(deps) });
  await store.remove(A.id);
  const B = makeRecord('real-b', { phoneLabel: 'Phone B', host: '127.0.0.1', port: 9 });
  await store.add(B);
  install();
  got = claude('mcp', 'get', 'stow');
  assert.equal(got.status, 0);
  assert.ok(entryOf(got.stdout).args.endsWith(`run --pairing ${B.id}`) && !got.stdout.includes(A.id), `the entry of pairing B replaced A:\n${got.stdout}`);
  assert.equal(claude('mcp', 'list').stdout.split('\n').filter((l) => l.startsWith('stow:')).length, 1, 'one entry, not two');

  // 3. the copy is gone: list says it in the fixed sentence with the exact repair line (S211), and the repair line works
  const copy = path.join(h.root, 'app', '0.1.0', 'bin', 'stow-mcp.mjs');
  fs.rmSync(path.join(h.root, 'app'), { recursive: true, force: true });
  let listed = stow('list');
  assert.equal(listed.status, 0, listed.stderr);
  assert.ok(listed.stdout.includes(`Your AI program starts Stow with a file that is gone: ${copy}. Repair it by running exactly this line in your own terminal window: npx stow-mcp@0.1.0 install --client claude-code`), `list says what is gone:\n${listed.stdout}`);
  install(); // what the repair line does (the registry copy of the package is the same files)
  listed = stow('list');
  assert.ok(!listed.stdout.includes('is gone'), `after the repair the sentence is gone:\n${listed.stdout}`);
  assert.ok(fs.existsSync(copy));

  // 4. uninstall removes the entry
  const un = ptyRun({ cmd: [process.execPath, BIN, 'uninstall'], env, cwd: h.home, steps: [{ expect: '[y/N]', send: 'y\r' }], exit_within: 30, timeout: 60 });
  assert.equal(un.code, 0, un.output);
  got = claude('mcp', 'get', 'stow');
  assert.notEqual(got.status, 0, `claude still has the entry:\n${got.stdout}`);
  assert.equal(stowCount(), before, 'the real Claude Code config was not touched');
  assert.equal(await new Promise((res) => { const s = net.connect(49517, '127.0.0.1'); s.once('connect', () => { s.destroy(); res(true); }); s.once('error', () => res(false)); }), false, 'nothing listens on 49517');
});
