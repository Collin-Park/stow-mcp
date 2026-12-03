// Group "package": lane T3 rounds C7 to C9 (spec-link S216 to S218): the container suite `test-real/` exists, is not shipped, is not part of `npm test`, and its
// static registry is a real npm registry for the packed tarball (the part of the suite that can be checked on any computer, without Docker).
//
// Why it works: the registry test starts the real `registry.mjs` on a free port with the tarball of THIS checkout and reads it with the real `npm view` and
// `npm pack`, so a registry that npm cannot read (wrong integrity, wrong tarball url, no 404 for other names) fails here, not 40 minutes into a container run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER = fileURLToPath(new URL('../../', import.meta.url));
const REAL = path.join(HELPER, 'test-real');
const pkg = JSON.parse(readFileSync(path.join(HELPER, 'package.json'), 'utf8'));

test('S216 the suite is there: README, run.sh (executable, valid bash), registry, cases, phone driver, terminals, the real Claude test', () => {
  for (const f of ['README.md', 'run.sh', 'registry.mjs', 'in_container/cases.py', 'in_container/entry.sh', 'in_container/phone_driver.mjs', 'terminals/Dockerfile', 'terminals/measure.sh', 'terminals/draw_qr.mjs', 'terminals/decode_png.py', 'claude_real.test.mjs']) {
    assert.ok(existsSync(path.join(REAL, f)), `test-real/${f}`);
  }
  assert.ok(statSync(path.join(REAL, 'run.sh')).mode & 0o100, 'run.sh is executable');
  for (const sh of ['run.sh', 'terminals/measure.sh', 'in_container/entry.sh']) execFileSync('bash', ['-n', path.join(REAL, sh)]);
  const readme = readFileSync(path.join(REAL, 'README.md'), 'utf8');
  for (const word of ['node:22-bookworm', 'node:24-bookworm', 'node:24-alpine', 'node:26', 'node:18-bookworm', 'node:20-bookworm', 'xterm', 'kitty', 'alacritty', 'gnome-terminal', 'zxing-cpp', 'OpenCV', 'QR_PATCH', 'CLAUDE_CONFIG_DIR', 'Linux machine with Docker']) {
    assert.ok(readme.includes(word), `the README names ${word}`);
  }
  const run = readFileSync(path.join(REAL, 'run.sh'), 'utf8');
  for (const word of ['npm pack', 'docker rmi', 'docker network rm', 'manifest inspect node:26']) assert.ok(run.includes(word), `run.sh: ${word}`);
});

test('S216 the suite is not part of `npm test` and not in the published package', () => {
  for (const [name, script] of Object.entries(pkg.scripts)) assert.ok(!script.includes('test-real'), `script ${name}`);
  assert.ok(!pkg.files.some((f) => f.startsWith('test')), JSON.stringify(pkg.files));
  const packed = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json'], { cwd: HELPER, encoding: 'utf8' }))[0].files.map((f) => f.path);
  assert.ok(!packed.some((f) => f.startsWith('test-real/') || f.startsWith('test/')), 'no test file is packed');
});

/** Starts registry.mjs on a free port for the tarball of this checkout. */
async function withRegistry(fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'stow-registry-'));
  const port = await new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => res(p)); }); });
  execFileSync('npm', ['pack', '--pack-destination', dir, '--silent'], { cwd: HELPER });
  const child = spawn(process.execPath, [path.join(REAL, 'registry.mjs'), dir, String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await new Promise((res, rej) => { child.stdout.once('data', res); child.once('exit', () => rej(new Error('the registry ended'))); setTimeout(() => rej(new Error('the registry did not start')), 10000); });
    await fn({ url: `http://127.0.0.1:${port}`, dir });
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
}

test('S216 registry.mjs is an npm registry for the tarball: the packument has the integrity of the file, npm view and npm pack read it, another name is 404', async () => {
  await withRegistry(async ({ url, dir }) => {
    const packument = await (await fetch(`${url}/${pkg.name}`)).json();
    assert.equal(packument['dist-tags'].latest, pkg.version);
    const tarball = packument.versions[pkg.version].dist;
    const bytes = Buffer.from(await (await fetch(tarball.tarball)).arrayBuffer());
    assert.equal(tarball.integrity, `sha512-${createHash('sha512').update(bytes).digest('base64')}`);
    assert.equal((await fetch(`${url}/some-other-package`)).status, 404);
    const env = { PATH: process.env.PATH, HOME: dir, npm_config_cache: path.join(dir, 'cache'), npm_config_update_notifier: 'false' };
    assert.equal(execFileSync('npm', ['view', `${pkg.name}@${pkg.version}`, 'version', '--registry', url], { env, encoding: 'utf8' }).trim(), pkg.version);
    const out = mkdtempSync(path.join(os.tmpdir(), 'stow-registry-out-'));
    try {
      execFileSync('npm', ['pack', `${pkg.name}@${pkg.version}`, '--registry', url, '--pack-destination', out, '--silent'], { env, cwd: out });
      assert.ok(existsSync(path.join(out, `${pkg.name}-${pkg.version}.tgz`)));
    } finally { rmSync(out, { recursive: true, force: true }); }
  });
});
