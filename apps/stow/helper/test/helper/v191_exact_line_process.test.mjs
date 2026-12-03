// Group "helper": v1.9.1 exact line round (spec-link S196, decision X3 and X2), REAL processes: bin/stow-mcp.mjs started as a
// child with real pipes (as an AI that runs a command in its shell does) or on a real pseudo terminal (as a person does), with the
// real install-lines.json and package.json. Written from the spec only.
//
// Why it works: the in-process tests inject their own install lines; these run the shipped files, so a line that is typed in the
// code, or an install-lines.json that does not reach the texts, shows here. Every child must end by itself within 5 s.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { HELPER_ROOT, ptyRun, realHome, startNode } from './support/real_home.mjs';

const BIN = path.join(HELPER_ROOT, 'bin', 'stow-mcp.mjs');
const NODE = process.execPath;
const python = (() => { try { execFileSync('python3', ['--version']); return true; } catch { return false; } })();
const PKG = JSON.parse(readFileSync(path.join(HELPER_ROOT, 'package.json'), 'utf8'));

// the decided sentences, typed here (the decision for version 0.1.0)
const NOT_TERMINAL_CONNECT = 'Run this in your own terminal window, not through your AI, because it shows a code only you should see. Run exactly this line there: npx stow-mcp@0.1.0 connect';
const NOT_TERMINAL_INSTALL = 'Run this in your own terminal window, not through your AI. Run exactly this line there: npx stow-mcp@0.1.0 install';
const RUN_LOCATION = 'This copy is not at its private install location. Run exactly this line, then use the command it prints: npx stow-mcp@0.1.0 install';

async function finished(p, label) {
  const exit = await Promise.race([p.exited, new Promise((r) => setTimeout(() => r(null), 5000))]);
  if (exit === null) { p.child.kill('SIGKILL'); assert.fail(`${label} did not end within 5 s:\n${p.state.out}${p.state.err}`); }
  return exit;
}

test('X3 the package of the real files is stow-mcp 0.1.0 (the sentences above are written for it)', () => {
  assert.equal(`${PKG.name}@${PKG.version}`, 'stow-mcp@0.1.0');
});

for (const [command, sentence] of [['connect', NOT_TERMINAL_CONNECT], ['install', NOT_TERMINAL_INSTALL]]) {
  test(`X3 ${command} run by a program with pipes (not a terminal) prints the exact line, exits 2 and creates no store`, async () => {
    const h = await realHome({ pairings: 0, copy: false });
    try {
      const p = startNode(BIN, [command], { env: h.env, cwd: h.home });
      p.child.stdin.end();
      const exit = await finished(p, command);
      assert.equal(exit.code, 2, p.state.out + p.state.err);
      assert.equal(p.state.out, `${sentence}\n`);
      assert.equal(p.state.err, '');
      assert.equal(existsSync(h.root), false, 'the store folder was not created');
      assert.ok(!readdirSync(h.home).some((n) => n.startsWith('.cursor') || n === 'app'), 'no AI client config and no copy was written');
    } finally { h.cleanup(); }
  });
}

test('X3 install with its output redirected (stdin is a terminal, stdout is not) is refused as well', { skip: !python }, async () => {
  const h = await realHome({ pairings: 0, copy: false });
  try {
    const r = ptyRun({ cmd: ['/bin/sh', '-c', `exec "${NODE}" "${BIN}" install > "${path.join(h.home, 'out.txt')}"`], env: h.env, cwd: h.home, steps: [], exit_within: 5 });
    assert.equal(r.exited, true, r.output);
    assert.equal(r.code, 2, r.output);
    assert.equal(readFileSync(path.join(h.home, 'out.txt'), 'utf8'), `${NOT_TERMINAL_INSTALL}\n`);
    assert.equal(existsSync(h.root), false, 'the store folder was not created');
  } finally { h.cleanup(); }
});

test('X3 install on a real terminal is not refused: it copies the package (exit 0) and does not say "terminal window"', { skip: !python }, async () => {
  const h = await realHome({ pairings: 0, copy: false });
  try {
    const r = ptyRun({ cmd: [NODE, BIN, 'install'], env: h.env, cwd: h.home, steps: [], exit_within: 5 });
    assert.equal(r.exited, true, r.output);
    assert.equal(r.code, 0, r.output);
    assert.ok(!r.output.includes('terminal window'), r.output);
    assert.ok(existsSync(path.join(h.root, 'app', PKG.version, 'bin', 'stow-mcp.mjs')), 'the private copy exists');
  } finally { h.cleanup(); }
});

test('X2 run from a copy that is not the private one prints the exact install line of the shipped package and exits 4', async () => {
  const h = await realHome({ pairings: 1, copy: false });
  try {
    const p = startNode(BIN, ['run'], { env: h.env, cwd: h.home });
    p.child.stdin.end();
    const exit = await finished(p, 'run');
    assert.equal(exit.code, 4, p.state.out + p.state.err);
    assert.ok(p.state.err.includes(RUN_LOCATION), p.state.err);
    assert.ok(!p.state.err.includes('install step'), p.state.err);
    assert.equal(p.state.out, '', 'stdout is for MCP only');
  } finally { h.cleanup(); }
});
