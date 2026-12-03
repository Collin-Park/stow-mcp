// Group "helper": checker v1.5, REAL processes (spec S173, S174, S175, S178, S179, S182): bin/stow-mcp.mjs started as a child,
// with a real pty (python3 pty) or real pipes and real signals. Written from the review findings node-robust N1, N2, N3, N7, N8, N9,
// helper-product F1 and supply-chain SC-7. Every child must end by itself within 2 s; a red run kills it and fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { HELPER_ROOT, ptyRun, realHome, startNode, until } from './support/real_home.mjs';

const BIN = path.join(HELPER_ROOT, 'bin', 'stow-mcp.mjs');
const NODE = process.execPath;
const python = (() => { try { execFileSync('python3', ['--version']); return true; } catch { return false; } })();

async function killAndWait(p) {
  if (p.state.exit === null) { p.child.kill('SIGKILL'); await p.exited; }
}

// ---------------------------------------------------------------- S173 run ends on SIGINT and SIGTERM (N1)
for (const sig of ['SIGTERM', 'SIGINT']) {
  test(`S173 run: ${sig} ends the process within 2 s while the client's stdin pipe stays open, exit code 0`, async () => {
    const h = await realHome();
    const p = startNode(h.script, ['run', '--pairing', h.records[0].id], { env: h.env });
    try {
      p.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 't', version: '1' } } })}\n`);
      await until(() => p.state.out.includes('"serverInfo"'), 5000, 'initialize answer');
      const t0 = Date.now();
      p.child.kill(sig);
      const exit = await Promise.race([p.exited, new Promise((r) => setTimeout(() => r(null), 2000))]);
      assert.notEqual(exit, null, `still alive ${Date.now() - t0} ms after ${sig}`);
      assert.equal(exit.code, 0);
    } finally {
      await killAndWait(p);
      h.cleanup();
    }
  });
}

// ---------------------------------------------------------------- S174 and S175 questions on a real terminal (N2, N3, helper F1)
function questionWorld(extra = {}) { return realHome({ pairings: 1, copy: false, ...extra }); }

test('S174 remove <number> with y on a real terminal prints its result and the process ends within 2 s', { skip: !python }, async () => {
  const h = await questionWorld();
  try {
    const r = ptyRun({ cmd: [NODE, BIN, 'remove', '1', '--local'], env: h.env, cwd: h.home, steps: [{ expect: '[y/N]', send: 'y\r' }], exit_within: 2 });
    assert.ok(r.output.includes('Removed this phone'), r.output);
    assert.equal(r.exited, true, `the process stayed alive after its last message:\n${r.output}`);
    assert.equal(r.code, 0);
  } finally { h.cleanup(); }
});

test('S174 uninstall with y on a real terminal ends within 2 s', { skip: !python }, async () => {
  const h = await questionWorld();
  try {
    mkdirSync(path.join(h.home, '.cursor'), { recursive: true });
    execFileSync('sh', ['-c', `printf '%s' '{"mcpServers":{"stow":{"command":"node","args":["x"]}}}' > "${path.join(h.home, '.cursor', 'mcp.json')}"`]);
    const r = ptyRun({ cmd: [NODE, BIN, 'uninstall'], env: h.env, cwd: h.home, steps: [{ expect: '[y/N]', send: 'y\r' }], exit_within: 2 });
    assert.equal(r.exited, true, `uninstall stayed alive after its last message:\n${r.output}`);
    assert.equal(r.code, 0);
  } finally { h.cleanup(); }
});

test('S175 remove <number>: Ctrl-C at the question cancels it, nothing is removed, the process ends within 2 s with exit 1', { skip: !python }, async () => {
  const h = await questionWorld();
  try {
    const r = ptyRun({ cmd: [NODE, BIN, 'remove', '1', '--local'], env: h.env, cwd: h.home, steps: [{ expect: '[y/N]', send: '\x03' }], exit_within: 2 });
    assert.equal(r.exited, true, `Ctrl-C did nothing:\n${r.output}`);
    assert.equal(r.code, 1);
    assert.ok(existsSync(path.join(h.root, 'pairings', `${h.records[0].id}.json`)), 'the pairing is still there');
  } finally { h.cleanup(); }
});

test('S175 uninstall: Ctrl-C at the question ends it within 2 s (it counts as no for the config entry)', { skip: !python }, async () => {
  const h = await questionWorld();
  try {
    mkdirSync(path.join(h.home, '.cursor'), { recursive: true });
    execFileSync('sh', ['-c', `printf '%s' '{"mcpServers":{"stow":{"command":"node","args":["x"]}}}' > "${path.join(h.home, '.cursor', 'mcp.json')}"`]);
    const r = ptyRun({ cmd: [NODE, BIN, 'uninstall'], env: h.env, cwd: h.home, steps: [{ expect: '[y/N]', send: '\x03' }], exit_within: 2 });
    assert.equal(r.exited, true, `Ctrl-C did nothing:\n${r.output}`);
  } finally { h.cleanup(); }
});

// ---------------------------------------------------------------- S178 store errors in plain words (N8) and S177 no relative store (N7)
test('S178 an unreadable store parent: list and install exit 3 with a plain sentence, no Node stack, no "node:internal"', { skip: process.getuid?.() === 0 }, async () => {
  const h = await realHome({ pairings: 0, copy: false });
  const parent = path.dirname(h.root);
  mkdirSync(parent, { recursive: true });
  chmodSync(parent, 0o000);
  try {
    for (const cmd of ['list', 'install']) {
      // v1.9.1 (S196) changed this test: `install` without a terminal is refused (exit 2) before it opens the store, so `install` runs on a pseudo terminal
      let code; let text;
      if (cmd === 'install' && python) {
        const r = ptyRun({ cmd: [NODE, BIN, cmd], env: h.env, cwd: h.home, steps: [], exit_within: 5 });
        assert.equal(r.exited, true, `${cmd} did not end`);
        code = r.code; text = r.output;
      } else if (cmd === 'install') continue;
      else {
        const p = startNode(BIN, [cmd], { env: h.env, cwd: h.home });
        const exit = await Promise.race([p.exited, new Promise((r) => setTimeout(() => r(null), 5000))]);
        assert.notEqual(exit, null, `${cmd} did not end`);
        code = exit.code; text = p.state.out + p.state.err;
      }
      assert.equal(code, 3, `${cmd}: ${text}`);
      assert.ok(!/node:internal|\n\s+at |Error:/.test(text), `${cmd} printed a stack:\n${text}`);
      assert.ok(text.trim().length > 0, 'it says something');
    }
  } finally { chmodSync(parent, 0o700); h.cleanup(); }
});

test('S177 HOME empty: install refuses with exit 3 and writes nothing into the current folder', { skip: !python }, async () => {
  const cwd = mkdtempSync(path.join(os.tmpdir(), 'stow-review-cwd-'));
  try {
    const env = { PATH: process.env.PATH, HOME: '', XDG_STATE_HOME: '' };
    // v1.9.1 (S196) changed this test: `install` without a terminal is refused (exit 2) before it opens the store, so it runs on a pseudo terminal
    const r = ptyRun({ cmd: [NODE, BIN, 'install'], env, cwd, steps: [], exit_within: 5 });
    assert.equal(r.exited, true, r.output);
    assert.deepEqual(readdirSync(cwd), [], `the current folder got: ${readdirSync(cwd)}`);
    assert.equal(r.code, 3, r.output);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- S179 EPIPE (N9)
test('S179 list with a closed stdout pipe ends with exit 0 and no stack on stderr', async () => {
  const h = await realHome({ pairings: 2, copy: false });
  try {
    const p = startNode(BIN, ['list'], { env: h.env, cwd: h.home });
    p.child.stdout.destroy();
    const exit = await Promise.race([p.exited, new Promise((r) => setTimeout(() => r(null), 5000))]);
    assert.notEqual(exit, null);
    assert.ok(!/EPIPE|Unhandled/.test(p.state.err), p.state.err);
    assert.equal(exit.code, 0);
  } finally { h.cleanup(); }
});

// ---------------------------------------------------------------- S182 doctor and a hostile .mcp.json (SC-7)
test('S182 doctor in a folder whose .mcp.json is a FIFO does not wait for ever: it goes on to the dial within 3 s', { skip: process.platform === 'win32' }, async () => {
  const h = await realHome({ pairings: 1, copy: true });
  const cwd = path.join(h.home, 'project');
  mkdirSync(cwd);
  execFileSync('mkfifo', [path.join(cwd, '.mcp.json')]);
  const p = startNode(h.script, ['doctor'], { env: h.env, cwd });
  try {
    await until(() => /Waking|Looking|not found|could not/i.test(p.state.out + p.state.err), 3000, 'doctor reaches the dial step').catch((e) => {
      assert.fail(`doctor is stuck on the FIFO: ${e.message}; output so far: ${JSON.stringify(p.state.out + p.state.err)}`);
    });
  } finally { await killAndWait(p); h.cleanup(); }
});
