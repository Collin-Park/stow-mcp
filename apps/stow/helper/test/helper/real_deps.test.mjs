// Group "helper": the real process boundary (api-link-v1 6.1, spec S33, S94).
// S33: `realDeps().isTTY` is true only when stdin AND stdout are terminals (a redirected stdout with a TTY stdin is NOT interactive:
// the QR must not go into a file or a pipe). S94: the real bin refuses a Node older than 22.0.0 with exit 4 and the fixed text.
// The tty cases need the `script` command (a pseudo-terminal); they are skipped with a reason where it is missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TEXTS } from '../../src/texts.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HELPER = path.resolve(HERE, '../..');
const CHILD = path.join(HERE, 'fixtures/tty_child.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stow-ttys-'));
const hasScript = spawnSync('script', ['-q', '/dev/null', 'true'], { stdio: 'ignore' }).status === 0 || spawnSync('script', ['-qec', 'true', '/dev/null'], { stdio: 'ignore' }).status === 0;
const sh = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

/** Runs the child under a pseudo-terminal; `redirect` is a shell fragment that changes the child's stdin or stdout. */
function underPty(redirect, out) {
  const cmd = `${sh(process.execPath)} ${sh(CHILD)} ${sh(out)} ${redirect}`;
  const args = process.platform === 'darwin' ? ['-q', '/dev/null', 'sh', '-c', cmd] : ['-qec', cmd, '/dev/null'];
  const r = spawnSync('script', args, { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
  assert.ok(fs.existsSync(out), `the child did not run: ${r.stdout}${r.stderr}`);
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

test('S33 realDeps().isTTY is false when neither stdin nor stdout is a terminal (pipes)', () => {
  const out = path.join(tmp, 'pipes.json');
  const r = spawnSync(process.execPath, [CHILD, out], { input: '', encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), { isTTY: false, stdinTTY: false, stdoutTTY: false });
});

test('S33 realDeps().isTTY is true when stdin and stdout are both terminals', { skip: hasScript ? false : 'no `script` command for a pseudo-terminal' }, () => {
  assert.deepEqual(underPty('', path.join(tmp, 'both.json')), { isTTY: true, stdinTTY: true, stdoutTTY: true });
});

test('S33 realDeps().isTTY is false when stdout is redirected to a file even though stdin is a terminal (the QR must not be written to a file)', { skip: hasScript ? false : 'no `script` command for a pseudo-terminal' }, () => {
  const r = underPty(`> ${sh(path.join(tmp, 'redirected.txt'))}`, path.join(tmp, 'redir.json'));
  assert.deepEqual(r, { isTTY: false, stdinTTY: true, stdoutTTY: false });
});

test('S33 realDeps().isTTY is false when stdin is not a terminal even though stdout is one', { skip: hasScript ? false : 'no `script` command for a pseudo-terminal' }, () => {
  const r = underPty('< /dev/null', path.join(tmp, 'stdin.json'));
  assert.deepEqual(r, { isTTY: false, stdinTTY: false, stdoutTTY: true });
});

// ---------------------------------------------------------------- S94 with a really old Node
const semverOk = (v) => Number(v.replace(/^v/, '').split('.')[0]) >= 22; // S203: the floor is 22.0.0
function oldNodes() {
  const found = new Set();
  if (process.env.STOW_OLD_NODE) found.add(process.env.STOW_OLD_NODE);
  if (!semverOk(process.version)) found.add(process.execPath);
  const nvm = path.join(os.homedir(), '.nvm/versions/node');
  if (fs.existsSync(nvm)) for (const v of fs.readdirSync(nvm)) if (!semverOk(v)) found.add(path.join(nvm, v, 'bin/node'));
  return [...found].filter((p) => fs.existsSync(p));
}
const OLD = oldNodes();

test('S94 the real bin run by a Node older than 22.0.0 refuses with exit 4 and the fixed text env.node_too_old (with that Node as `have`), and starts nothing', { skip: OLD.length ? false : 'no Node older than 22.0.0 on this machine (set STOW_OLD_NODE=/path/to/node to run it)' }, () => {
  for (const node of OLD) {
    const have = spawnSync(node, ['-p', 'process.versions.node'], { encoding: 'utf8' }).stdout.trim();
    const home = fs.mkdtempSync(path.join(tmp, 'home-'));
    for (const cmd of ['connect', 'run', 'doctor']) {
      const r = spawnSync(node, [path.join(HELPER, 'bin/stow-mcp.mjs'), cmd], { encoding: 'utf8', timeout: 20000, input: '', env: { PATH: process.env.PATH, HOME: home, XDG_STATE_HOME: path.join(home, 'state'), LOCALAPPDATA: home } });
      assert.equal(r.status, 4, `${cmd} with Node ${have}: exit ${r.status}\n${r.stdout}${r.stderr}`);
      const want = TEXTS['env.node_too_old'].wording.replace('{need}', '22.0.0').replace('{have}', have);
      assert.ok(`${r.stdout}${r.stderr}`.includes(want), `${cmd}: the text is not there:\n${r.stdout}${r.stderr}`);
      assert.equal(fs.readdirSync(home).length, 0, `${cmd}: nothing was created in HOME`);
    }
  }
});
