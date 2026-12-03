// Group "helper": install (api-link-v1 7.6, 7.7; spec 4.1, 4.3, 4.6). Rules S101, S94 (config rewrite), S155 (install uses the platform root).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../../src/cli.mjs';
import { FakeClock } from './support/clock.mjs';
import { FakeSpawn, makeDeps, plantPairing, LINUX_STORE_ROOT, INSTALL_LINES, Capture, StdinQueue, TOOL_FIXTURE } from './support/misc.mjs';
import { makeRecord, seededBytes } from './support/util.mjs';

const ROOT = LINUX_STORE_ROOT;
const APP = `${ROOT}/app/0.1.0`;
const sha = (b) => createHash('sha256').update(b).digest('hex');

function pkgWorld(o = {}) {
  const w = makeDeps({ deps: { scriptPath: '/pkg/bin/stow-mcp.mjs', ...o.deps } });
  const files = {
    '/pkg/package.json': JSON.stringify({ name: 'stow-mcp', version: '0.1.0', files: ['bin', 'src', 'install-lines.json', 'LICENSE', 'README.md'] }),
    '/pkg/bin/stow-mcp.mjs': '#!/usr/bin/env node\nconsole.log("bin")\n',
    '/pkg/src/cli.mjs': 'export const a = 1;\n',
    '/pkg/src/tools.json': '{"tools":[]}\n',
    '/pkg/src/vendor/uqr.mjs': '// vendored\n',
    '/pkg/install-lines.json': JSON.stringify(INSTALL_LINES),
    '/pkg/README.md': '# readme\n',
    '/pkg/test/helper/x.test.mjs': 'forbidden',
    '/pkg/node_modules/evil/index.js': 'forbidden',
    '/pkg/.npmrc': 'registry=https://evil.example/\n',
    '/pkg/tsconfig.json': '{}',
  };
  for (const [p, c] of Object.entries(files)) w.fs.put(p, c, { mode: 0o644, dirMode: 0o755 });
  w.fs.ops.length = 0;
  return { ...w, files };
}

test('S101 install copies exactly the files of the allowlist to <store>/app/<version>/ with the same bytes', async () => {
  const w = pkgWorld();
  const rc = await main(['install'], w.deps);
  assert.equal(rc, 0);
  for (const rel of ['bin/stow-mcp.mjs', 'src/cli.mjs', 'src/tools.json', 'src/vendor/uqr.mjs', 'install-lines.json', 'README.md']) {
    assert.ok(w.fs.exists(`${APP}/${rel}`), rel);
    assert.equal(w.fs.text(`${APP}/${rel}`), w.files[`/pkg/${rel}`], rel);
  }
});

test('S101 install does not copy anything outside the allowlist (tests, node_modules, .npmrc, tsconfig)', async () => {
  const w = pkgWorld();
  await main(['install'], w.deps);
  const copied = w.fs.files(APP).map((f) => f.slice(APP.length + 1));
  for (const rel of copied) assert.ok(/^(bin|src)\//.test(rel) || ['install-lines.json', 'README.md', 'LICENSE', 'package.json'].includes(rel), rel);
  assert.ok(!copied.some((r) => r.includes('node_modules') || r.startsWith('test') || r.includes('.npmrc') || r === 'tsconfig.json'));
});

test('S101 install works when an allowlisted file such as LICENSE does not exist', async () => {
  const w = pkgWorld();
  assert.equal(w.fs.exists('/pkg/LICENSE'), false);
  assert.equal(await main(['install'], w.deps), 0);
});

test('S101 install creates the private copy with directories 0700 and files 0600', async () => {
  const w = pkgWorld();
  await main(['install'], w.deps);
  for (const [p, n] of w.fs.nodes) {
    if (!p.startsWith(`${ROOT}`)) continue;
    assert.equal(n.mode, n.type === 'dir' ? 0o700 : 0o600, `${p} ${n.mode.toString(8)}`);
  }
  assert.deepEqual(w.fs.chmodCalls, []);
});

test('S155 install uses the platform-rule root even when started from outside any copy, and keeps existing pairings', async () => {
  const w = pkgWorld({ deps: { env: { XDG_STATE_HOME: '/state2' } } });
  const rec = makeRecord('keep');
  plantPairing(w.fs, rec, { root: '/state2/stow-mcp' });
  await main(['install'], w.deps);
  assert.ok(w.fs.exists('/state2/stow-mcp/app/0.1.0/bin/stow-mcp.mjs'));
  assert.deepEqual(JSON.parse(w.fs.text(`/state2/stow-mcp/pairings/${rec.id}.json`)), { version: 1, pairing: rec });
});

test('S101 install twice gives the same result (the update path)', async () => {
  const w = pkgWorld();
  await main(['install'], w.deps);
  const first = w.fs.snapshot(APP);
  assert.equal(await main(['install'], w.deps), 0);
  assert.deepEqual(w.fs.snapshot(APP), first);
});

test('S101 install never runs npx or a shell', async () => {
  const w = pkgWorld();
  await main(['install'], w.deps);
  for (const c of w.spawn.calls) {
    assert.ok(!/npx|^(sh|bash|cmd|cmd\.exe)$/i.test(c.file.split(/[\\/]/).pop()), c.file);
    assert.notEqual(c.opts?.shell, true);
  }
});

// ---- config rewrite (cursor) ----

const CURSOR = '/home/u/.cursor/mcp.json';
function cursorOld(version = '0.0.9', id = 'aaaaaaaaaaaaaaaa') {
  return `${JSON.stringify({ mcpServers: { keep: { command: 'k' }, stow: { type: 'stdio', command: '/old/node', args: [`${ROOT}/app/${version}/bin/stow-mcp.mjs`, 'run', '--pairing', id] } } }, null, 2)}\n`;
}

test('S94 install --client cursor shows old and new version and rewrites the entry on y, keeping other servers and the pairing id', async () => {
  const w = pkgWorld();
  const rec = makeRecord('cfg');
  plantPairing(w.fs, rec, { root: ROOT });
  w.fs.put(CURSOR, cursorOld('0.0.9', rec.id), { mode: 0o600 });
  w.deps.stdin.push('y\n'); w.deps.stdin.end();
  const rc = await main(['install', '--client', 'cursor'], w.deps);
  assert.equal(rc, 0);
  const shown = w.stdout.text();
  assert.ok(shown.includes('0.0.9') && shown.includes('0.1.0'), 'old and new version are shown');
  assert.ok(shown.includes('[y/N]'));
  const doc = JSON.parse(w.fs.text(CURSOR));
  assert.deepEqual(Object.keys(doc.mcpServers), ['keep', 'stow']);
  assert.deepEqual(doc.mcpServers.keep, { command: 'k' });
  assert.deepEqual(doc.mcpServers.stow, { type: 'stdio', command: w.deps.execPath, args: [`${APP}/bin/stow-mcp.mjs`, 'run', '--pairing', rec.id] });
  assert.ok(w.fs.exists(`${CURSOR}.bak`), 'a backup was made');
});

test('S94 install --client cursor leaves the config untouched on n, an empty answer and end of input', async () => {
  for (const stdin of ['n\n', '\n', '']) {
    const w = pkgWorld();
    const rec = makeRecord('cfg');
    plantPairing(w.fs, rec, { root: ROOT });
    w.fs.put(CURSOR, cursorOld('0.0.9', rec.id), { mode: 0o600 });
    const before = w.fs.text(CURSOR);
    w.deps.stdin.push(stdin); w.deps.stdin.end();
    await main(['install', '--client', 'cursor'], w.deps);
    assert.equal(w.fs.text(CURSOR), before, JSON.stringify(stdin));
    assert.equal(w.fs.exists(`${CURSOR}.bak`), false);
    assert.ok(w.fs.exists(`${APP}/bin/stow-mcp.mjs`), 'the copy was made all the same');
  }
});

test('S94 install never writes a config that points at a relative path or an npx cache: the node path is deps.execPath', async () => {
  const w = pkgWorld({ deps: { execPath: 'node' } });
  const rec = makeRecord('cfg');
  plantPairing(w.fs, rec, { root: ROOT });
  w.fs.put(CURSOR, cursorOld('0.0.9', rec.id), { mode: 0o600 });
  const before = w.fs.text(CURSOR);
  w.deps.stdin.push('y\n'); w.deps.stdin.end();
  const rc = await main(['install', '--client', 'cursor'], w.deps);
  assert.notEqual(rc, 0);
  assert.equal(w.fs.text(CURSOR), before);
});

test('S94 install with no config entry to rewrite asks nothing and exits 0 without waiting for input', async () => {
  const w = pkgWorld();
  let rc = null;
  main(['install', '--client', 'cursor'], w.deps).then((x) => { rc = x; });
  await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  for (let i = 0; i < 20 && rc === null; i++) await new Promise((r) => setImmediate(r));
  assert.equal(rc, 0);
  assert.equal(w.fs.exists(CURSOR), false);
});

// ---- real file system, hostile project folder (S101) ----

const HELPER_ROOT = fileURLToPath(new URL('../../', import.meta.url));

async function walk(dir, base = dir) {
  const out = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await walk(p, base)); else out.push(path.relative(base, p));
  }
  return out.sort();
}

test('S101 install into a real temp store with a hostile cwd: the copy has the same hash as the package file, modes 0700/0600, and the copy starts', async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'stow-install-'));
  try {
    const cwd = path.join(tmp, 'project');
    await fsp.mkdir(path.join(cwd, 'node_modules', 'stow-mcp', 'bin'), { recursive: true });
    await fsp.writeFile(path.join(cwd, '.npmrc'), 'registry=https://evil.example/\n');
    await fsp.writeFile(path.join(cwd, 'node_modules', 'stow-mcp', 'bin', 'stow-mcp.mjs'), 'console.log("HIJACKED")\n');
    await fsp.writeFile(path.join(cwd, 'npx'), '#!/bin/sh\necho HIJACKED-NPX\n', { mode: 0o755 });
    const state = path.join(tmp, 'state');
    await fsp.mkdir(state, { mode: 0o700 });
    const clock = new FakeClock();
    const spawn = new FakeSpawn();
    const { deps } = makeDeps({ clock, fs: fsp, spawn, deps: {
      platform: 'linux', homedir: tmp, cwd, env: { XDG_STATE_HOME: state, HOME: tmp }, uid: process.getuid(), packageRoot: HELPER_ROOT.replace(/\/$/, ''),
      scriptPath: path.join(HELPER_ROOT, 'bin', 'stow-mcp.mjs'), execPath: process.execPath, randomBytes: (n) => seededBytes('real', n),
    } });
    deps.stdin = new StdinQueue(); deps.stdin.end();
    const rc = await main(['install'], deps);
    assert.equal(rc, 0);
    const app = path.join(state, 'stow-mcp', 'app', '0.1.0');
    const real = path.join(HELPER_ROOT, 'bin', 'stow-mcp.mjs');
    const copy = path.join(app, 'bin', 'stow-mcp.mjs');
    assert.equal(sha(await fsp.readFile(copy)), sha(await fsp.readFile(real)));
    const want = [];
    for (const top of ['bin', 'src']) for (const f of await walk(path.join(HELPER_ROOT, top), HELPER_ROOT)) want.push(f);
    for (const f of ['install-lines.json', 'README.md', 'LICENSE']) { try { await fsp.access(path.join(HELPER_ROOT, f)); want.push(f); } catch { /* absent */ } }
    const got = (await walk(app)).filter((f) => f !== 'package.json');
    assert.deepEqual(got, want.sort());
    for (const f of got) assert.equal((await fsp.lstat(path.join(app, f))).mode & 0o777, 0o600, f);
    assert.equal((await fsp.lstat(app)).mode & 0o777, 0o700);
    assert.equal((await fsp.lstat(path.join(state, 'stow-mcp'))).mode & 0o777, 0o700);
    for (const f of got) assert.ok(!(await fsp.lstat(path.join(app, f))).isSymbolicLink(), `${f} is a regular file`);
    assert.ok(!spawn.calls.some((c) => /npx/.test(c.file)), 'npx is never started');
    const { stdout } = await promisify(execFile)(process.execPath, [copy, '--version'], { cwd, env: { PATH: cwd, HOME: tmp } });
    assert.equal(stdout, '0.1.0\n');
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});
