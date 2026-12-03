// Group "package": npm package contents and release files (api-link-v1 7.7; spec 4.5).
// Rules S90, S91, S93, S99, S100, S150 (tools.json form of the real file).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { C } from '../../src/constants.mjs';
import { VERSION } from '../../src/cli.mjs';

const HELPER = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const REPO = fileURLToPath(new URL('../../../../../', import.meta.url)).replace(/\/$/, '');
const read = (rel) => readFileSync(path.join(HELPER, rel), 'utf8');
const pkg = () => JSON.parse(read('package.json'));
const lines = () => JSON.parse(read('install-lines.json'));
const run = promisify(execFile);
const STRICT = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

// ================================================================ package.json (S90)

test('S90 package.json has no dependency of any kind', () => {
  const p = pkg();
  for (const k of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies', 'bundleDependencies']) {
    assert.ok(p[k] === undefined || Object.keys(p[k]).length === 0, k);
  }
});

test('S90 package.json has none of the install-time scripts preinstall, install, postinstall, prepare', () => {
  const s = pkg().scripts ?? {};
  for (const k of ['preinstall', 'install', 'postinstall', 'prepare']) assert.equal(Object.hasOwn(s, k), false, k);
});

test('S90 bin has only stow-mcp and it is a file of the package that starts with a node shebang', () => {
  const p = pkg();
  assert.deepEqual(Object.keys(p.bin), ['stow-mcp']);
  assert.equal(p.bin['stow-mcp'], 'bin/stow-mcp.mjs');
  assert.ok(existsSync(path.join(HELPER, p.bin['stow-mcp'])));
  assert.ok(read(p.bin['stow-mcp']).startsWith('#!/usr/bin/env node\n'));
});

test('S90 S203 package.json: type module, engines node >=22.0.0, the files allowlist of the API, no gyp or other install hooks', () => {
  const p = pkg();
  assert.equal(p.type, 'module');
  assert.deepEqual(p.engines, { node: '>=22.0.0' });
  assert.deepEqual(p.files, ['bin', 'src', 'install-lines.json', 'LICENSE', 'README.md']);
  assert.equal(existsSync(path.join(HELPER, 'binding.gyp')), false, 'a binding.gyp makes npm run node-gyp rebuild on install');
  assert.equal(p.gypfile, undefined);
});

test('S90 package name is the (unscoped, S195) name of the install lines and the version is the helper version', () => {
  const p = pkg(); const l = lines();
  assert.equal(p.name, l.name);
  assert.equal(p.version, l.version);
  assert.equal(p.version, C.helperVersion);
  assert.equal(p.version, VERSION);
  assert.match(p.version, STRICT);
});

test('S90 no source file imports a package: only node: builtins and relative files (zero dependencies)', () => {
  const bad = [];
  const scan = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) { scan(full); continue; }
      if (!/\.(mjs|js|cjs)$/.test(name)) continue;
      const text = readFileSync(full, 'utf8');
      for (const m of text.matchAll(/(?:^|\n)\s*(?:import|export)\s[^'"\n]*?from\s*['"]([^'"]+)['"]|(?:^|[^.\w])import\s*\(\s*['"]([^'"]+)['"]\s*\)|(?:^|[^.\w])require\s*\(\s*['"]([^'"]+)['"]\s*\)|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g)) {
        const spec = m[1] ?? m[2] ?? m[3] ?? m[4];
        if (!(spec.startsWith('node:') || spec.startsWith('./') || spec.startsWith('../'))) bad.push(`${path.relative(HELPER, full)}: ${spec}`);
      }
    }
  };
  scan(path.join(HELPER, 'src')); scan(path.join(HELPER, 'bin'));
  assert.deepEqual(bad, []);
});

// ================================================================ tarball (S91)

async function pack() {
  const { stdout } = await run('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: HELPER, maxBuffer: 20 * 1024 * 1024, env: { ...process.env, npm_config_offline: 'true', npm_config_update_notifier: 'false' } });
  const json = JSON.parse(stdout);
  assert.equal(json.length, 1);
  return json[0];
}

test('S91 npm pack --dry-run lists only allowlisted files and package.json', async () => {
  const r = await pack();
  const allowed = (p) => p === 'package.json' || /^(bin|src)\//.test(p) || ['install-lines.json', 'LICENSE', 'README.md'].includes(p) || /^(LICENSE|LICENCE)(\.[a-z]+)?$/i.test(p);
  const outside = r.files.map((f) => f.path).filter((p) => !allowed(p));
  assert.deepEqual(outside, []);
});

test('S91 the tarball holds the files the helper needs: bin, tools list, vendored QR file with its hash, install lines', async () => {
  const names = (await pack()).files.map((f) => f.path);
  for (const must of ['package.json', 'bin/stow-mcp.mjs', 'src/cli.mjs', 'src/tools.json', 'src/vendor/uqr.mjs', 'src/vendor/uqr.mjs.sha256', 'install-lines.json', 'README.md']) assert.ok(names.includes(must), must);
});

test('S91 the tarball holds no test, no config of a project, no secret, no node_modules', async () => {
  const names = (await pack()).files.map((f) => f.path);
  assert.deepEqual(names.filter((p) => /^test\//.test(p) || /node_modules|\.npmrc|\.env|tsconfig|\.git|\.pem|\.key$/i.test(p)), []);
});

test('S91 the tarball is under 153,600 bytes', async () => {
  const r = await pack();
  assert.ok(r.size < 153600, `size ${r.size}`);
});

test('S91 the files of src that the package lists include every .mjs file of src (nothing the helper needs is left out)', async () => {
  const names = new Set((await pack()).files.map((f) => f.path));
  const missing = [];
  const scan = (dir) => { for (const n of readdirSync(dir)) { const f = path.join(dir, n); if (statSync(f).isDirectory()) scan(f); else if (!names.has(path.relative(HELPER, f))) missing.push(path.relative(HELPER, f)); } };
  scan(path.join(HELPER, 'src')); scan(path.join(HELPER, 'bin'));
  assert.deepEqual(missing, []);
});

for (const ignoreScripts of [false, true]) {
  test(`S91 the tarball installs offline ${ignoreScripts ? 'with' : 'without'} --ignore-scripts, adds no dependency and the installed bin prints the version`, async () => {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'stow-pack-'));
    try {
      const env = { ...process.env, npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false', npm_config_cache: path.join(tmp, 'cache') };
      await run('npm', ['pack', '--ignore-scripts', '--pack-destination', tmp], { cwd: HELPER, env });
      const tgz = (await fsp.readdir(tmp)).find((n) => n.endsWith('.tgz'));
      assert.ok(tgz, 'a tarball was made');
      const proj = path.join(tmp, 'proj');
      await fsp.mkdir(proj);
      await fsp.writeFile(path.join(proj, 'package.json'), '{"name":"t","version":"1.0.0","private":true}');
      await run('npm', ['install', path.join(tmp, tgz), '--offline', ...(ignoreScripts ? ['--ignore-scripts'] : [])], { cwd: proj, env });
      const base = path.join(proj, 'node_modules', 'stow-mcp');
      assert.ok(existsSync(path.join(base, 'bin', 'stow-mcp.mjs')));
      const installed = JSON.parse(await fsp.readFile(path.join(proj, 'node_modules', '.package-lock.json'), 'utf8'));
      assert.deepEqual(Object.keys(installed.packages).filter((k) => k !== '' && !k.endsWith('stow-mcp')), [], 'no dependency was pulled in');
      const { stdout } = await run(process.execPath, [path.join(base, 'bin', 'stow-mcp.mjs'), '--version'], { cwd: proj, env: { PATH: '', HOME: tmp } });
      assert.equal(stdout, `${C.helperVersion}\n`);
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });
}

// ================================================================ vendored QR file (S93)

test('S93 src/vendor/uqr.mjs.sha256 holds the SHA-256 of src/vendor/uqr.mjs', () => {
  const want = createHash('sha256').update(readFileSync(path.join(HELPER, 'src/vendor/uqr.mjs'))).digest('hex');
  const got = read('src/vendor/uqr.mjs.sha256').trim().split(/\s+/)[0];
  assert.match(got, /^[0-9a-f]{64}$/);
  assert.equal(got, want);
});

test('S93 the vendored file keeps its license header and has no import of a package', () => {
  const t = read('src/vendor/uqr.mjs');
  const head = t.slice(0, 2500);
  assert.ok(/MIT License/.test(head));
  assert.ok(/Copyright/.test(head));
  assert.ok(/uqr/i.test(head));
  assert.ok(!/(^|\n)\s*import\s[^;]*from\s*['"][^./n]/.test(t));
  assert.ok(!/\brequire\s*\(/.test(t));
});

// ================================================================ tools.json form (S150, S152 file side)

const FORBIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cs}]/u;
function stringsOf(v, out = []) {
  if (typeof v === 'string') out.push({ s: v });
  else if (Array.isArray(v)) v.forEach((x) => stringsOf(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push({ s: k }); stringsOf(x, out); }
  return out;
}

test('S150 src/tools.json is under 256 KiB, has only the key tools and no nextCursor', () => {
  const raw = read('src/tools.json');
  assert.ok(Buffer.byteLength(raw) <= 256 * 1024);
  const j = JSON.parse(raw);
  assert.deepEqual(Object.keys(j), ['tools']);
  assert.ok(Array.isArray(j.tools) && j.tools.length > 0);
});

test('S150 every tool object has only the allowed keys, a valid name and a description of at most 8 KiB', () => {
  const j = JSON.parse(read('src/tools.json'));
  const allowed = new Set(['name', 'title', 'description', 'inputSchema', 'outputSchema', 'annotations']);
  const names = new Set();
  for (const t of j.tools) {
    for (const k of Object.keys(t)) assert.ok(allowed.has(k), `${t.name}: key ${k}`);
    assert.match(t.name, /^[A-Za-z0-9_.-]{1,64}$/);
    assert.notEqual(t.name, 'stow_status');
    assert.ok(!names.has(t.name), `duplicate ${t.name}`); names.add(t.name);
    assert.equal(typeof t.description, 'string');
    assert.ok(Buffer.byteLength(t.description) <= 8192, `${t.name} description size`);
    assert.equal(typeof t.inputSchema, 'object');
  }
});

test('S150 no string anywhere in tools.json holds a control, format, line/paragraph separator, private-use or surrogate character (newline and tab only inside descriptions)', () => {
  const j = JSON.parse(read('src/tools.json'));
  for (const t of j.tools) {
    for (const { s } of stringsOf(t)) {
      const stripped = s === t.description ? s.replace(/[\n\t]/g, '') : s.replace(/[\n\t]/g, '\u0000');
      assert.ok(!FORBIDDEN.test(stripped), `${t.name}: ${JSON.stringify(s.slice(0, 60))}`);
    }
  }
});

// ================================================================ install lines (S100)

test('S100 install-lines.json holds exactly the keys of the API (S204: no integrity) and strict, pinned values', () => {
  const l = lines();
  assert.deepEqual(Object.keys(l).sort(), ['confirmLine', 'helpLine', 'lines', 'name', 'version', 'windowsCmdNote'], 'S204: a package cannot hold its own hash, so there is no integrity key');
  assert.match(l.version, STRICT);
});

test('S100 the two lines are "cd ~" and "npx <name>@<exact version> connect", with no --yes, no --registry and no @latest', () => {
  const l = lines();
  assert.deepEqual(l.lines, ['cd ~', `npx ${l.name}@${l.version} connect`]);
  for (const line of l.lines) assert.ok(!/--yes|-y\b|--registry|@latest/.test(line), line);
});

test('S100 the confirm line, the Windows note and the help line follow the spec wording', () => {
  const l = lines();
  assert.equal(l.confirmLine, `npx must say it will install ${l.name}@${l.version}. If it shows any other name, answer n.`);
  assert.equal(l.windowsCmdNote, 'cd /d %USERPROFILE%');
  assert.equal(l.helpLine, `npx --registry=https://registry.npmjs.org/ ${l.name}@${l.version} connect`);
});

test('S100 the name in the install lines is not a look-alike: it is the package name of package.json', () => {
  const l = lines();
  assert.equal(l.name, pkg().name);
});

// ================================================================ release workflow (S99)

// P39: the helper is published from a SEPARATE public repository and the monorepo is private, so the release workflow is a
// TEMPLATE at apps/stow/helper/release/stow-mcp-release.yml (copied into the public repository at the first release). The monorepo
// carries no workflow file for it, and the template is not part of the published package (`files` has no `release`).
const WF = path.join(HELPER, 'release', 'stow-mcp-release.yml');

test('S99 (P39) the release workflow TEMPLATE exists at apps/stow/helper/release/stow-mcp-release.yml', () => {
  assert.ok(existsSync(WF), `${WF} must exist`);
});

test('S99 (P39) the monorepo carries no workflow file for the helper release (no .github/workflows/stow-mcp-release.yml)', () => {
  assert.equal(existsSync(path.join(REPO, '.github', 'workflows', 'stow-mcp-release.yml')), false);
  const dir = path.join(REPO, '.github', 'workflows');
  const names = existsSync(dir) ? readdirSync(dir) : [];
  assert.deepEqual(names.filter((n) => /stow-mcp|stow-link/.test(n)), [], 'no workflow for the helper or for the link checker lock (P39)');
  assert.equal(existsSync(path.join(REPO, 'apps', 'stow', 'tools')), false, 'no apps/stow/tools folder (P39)');
});

test('S99 (P39) the template is not part of the published package: the tarball holds no release/ file', async () => {
  const names = (await pack()).files.map((f) => f.path);
  assert.deepEqual(names.filter((p) => /^release\//.test(p) || /\.ya?ml$/.test(p)), []);
});

test('S99 the release workflow runs on a GitHub-hosted runner, never a self-hosted one', () => {
  const t = readFileSync(WF, 'utf8');
  const runsOn = [...t.matchAll(/^\s*runs-on:\s*(.+?)\s*$/gm)].map((m) => m[1]);
  assert.ok(runsOn.length >= 1);
  for (const r of runsOn) {
    assert.ok(/^["']?(ubuntu-(latest|22\.04|24\.04)|macos-[\w.-]+|windows-[\w.-]+)["']?$/.test(r), `runs-on: ${r}`);
    assert.ok(!new RegExp(['self-hosted', 'col' + 'lin', 'ppv'].join('|'), 'i').test(r));
  }
  assert.ok(!/self-hosted/.test(t));
});

test('S99 every action is pinned by a 40-hex commit SHA', () => {
  const t = readFileSync(WF, 'utf8');
  const uses = [...t.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1].replace(/["']/g, ''));
  assert.ok(uses.length >= 1);
  for (const u of uses) assert.match(u, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, u);
});

test('S99 permissions are minimal: id-token write and contents read, nothing else writable', () => {
  const t = readFileSync(WF, 'utf8');
  assert.match(t, /^\s*permissions:\s*$/m);
  assert.match(t, /^\s*id-token:\s*write\s*$/m);
  assert.match(t, /^\s*contents:\s*read\s*$/m);
  const writes = [...t.matchAll(/^\s*([a-z-]+):\s*write\s*$/gm)].map((m) => m[1]);
  assert.deepEqual([...new Set(writes)], ['id-token'], 'only id-token is writable (the stage jobs each hold it, S241)');
  assert.ok(!/permissions:\s*write-all/.test(t));
});

test('S99 the workflow holds no long-lived npm token and runs the tests before it publishes', () => {
  const t = readFileSync(WF, 'utf8');
  assert.ok(!/secrets\.[A-Z_]*(NPM|TOKEN)/i.test(t));
  assert.ok(!/NODE_AUTH_TOKEN/.test(t));
  const iTest = t.search(/node --test|npm (run )?test/);
  const iPub = t.search(/npm (stage )?publish/);
  assert.ok(iTest >= 0, 'tests run');
  assert.ok(iPub >= 0, 'a publish step exists');
  assert.ok(iTest < iPub, 'tests come before the publish');
});

/** The gate rule, read from the TEXT of a workflow (4.5, SP-9): it names staged publishing, or a job key `environment: <name>` comes before the publish step. */
function humanGate(text) {
  const namesStaged = /stag(e|ed|ing)[ -]?publish/i.test(text);
  const env = text.match(/^\s*environment:\s*["']?([^\s"'#]+)["']?\s*(#.*)?$/m);
  const iEnv = env ? text.indexOf(env[0]) : -1;
  const iPub = text.search(/npm\s+(stage\s+)?publish/);
  return iPub >= 0 && (namesStaged || (iEnv >= 0 && iEnv < iPub && !/^(none|null|false)$/i.test(env[1])));
}

test('S99 the publish is behind a human gate, judged by the text of the template only (4.5, SP-9): staged publishing is named, or a job is bound to a GitHub Environment before the publish step', () => {
  assert.equal(humanGate(readFileSync(WF, 'utf8')), true, 'a bare publish with no staged publishing and no environment gate: nothing makes a human approve it');
});

test('S99 the gate rule itself: a bare publish, an environment of none, an environment after the publish step: no gate; an environment before it, or staged publishing named: a gate', () => {
  assert.equal(humanGate('jobs:\n  p:\n    steps:\n      - run: npm publish --provenance\n'), false);
  assert.equal(humanGate('jobs:\n  p:\n    environment: none\n    steps:\n      - run: npm publish\n'), false);
  assert.equal(humanGate('jobs:\n  p:\n    steps:\n      - run: npm publish\n    environment: release\n'), false);
  assert.equal(humanGate('jobs:\n  p:\n    environment: release\n    steps:\n      - run: npm publish\n'), true);
  assert.equal(humanGate('jobs:\n  p:\n    steps:\n      - name: Staged publishing\n        run: npm stage publish\n'), true);
  assert.equal(humanGate('jobs:\n  p:\n    steps:\n      - name: Staged publishing\n        run: echo nothing\n'), false, 'no publish step at all');
});

test('S99 the workflow uses Node 22.14 or newer', () => {
  const t = readFileSync(WF, 'utf8');
  const versions = [...t.matchAll(/node-version:\s*["']?([0-9.x]+)["']?/g)].map((m) => m[1]);
  assert.ok(versions.length >= 1);
  for (const v of versions) {
    const [major, minor = '0'] = v.split('.');
    assert.ok(Number(major) > 22 || (Number(major) === 22 && Number(minor) >= 14), `node-version ${v}`);
  }
});
