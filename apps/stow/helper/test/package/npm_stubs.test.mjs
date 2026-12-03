// Group "package": npm publish fix N7 (spec-link S241, amended by N9 / S243): the typo stub `stow-mpc` under apps/stow/helper/stubs/<name>; npm blocks `stowmcp`, so it has none.
// Part of the PUBLIC SUBSET (S238): it reads only files of the helper folder.
//
// Why it works: a person who mistypes the name runs the stub, so the tests judge what that person sees (the exact text on stderr, the exit code 1,
// nothing on stdout, the same answer whatever arguments follow) and what npm would publish (the packed file list, the package.json fields). The lines
// are compared with `install-lines.json` read at test time, so a stub that keeps an old copy of the lines after a version change fails here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const read = (rel) => readFileSync(path.join(HELPER, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));
const run = promisify(execFile);

const STUBS = ['stow-mpc'];
const dir = (name) => `stubs/${name}`;
const expectedText = (name) => `You typed ${name}. The package is stow-mcp.\n${readJson('install-lines.json').lines.join('\n')}\n`;

const ALLOWED_KEYS = new Set(['name', 'version', 'description', 'license', 'author', 'repository', 'homepage', 'bugs', 'engines', 'files', 'bin', 'type', 'keywords']);
const REQUIRED_KEYS = ['name', 'version', 'license', 'author', 'repository', 'engines', 'files', 'bin'];

for (const name of STUBS) {
  test(`S241 ${name}: package.json has the fields of the spec, version 0.1.0, MIT, the legal author and the repository of the helper with its own directory`, () => {
    const p = readJson(`${dir(name)}/package.json`);
    const helper = readJson('package.json');
    for (const k of REQUIRED_KEYS) assert.ok(k in p, `key ${k}`);
    for (const k of Object.keys(p)) assert.ok(ALLOWED_KEYS.has(k), `unexpected key ${k}`);
    assert.equal(p.name, name);
    assert.equal(p.version, '0.1.0');
    assert.equal(p.license, 'MIT');
    assert.equal(p.author, 'PPV Enterprises LLC');
    assert.deepEqual(p.repository, { type: 'git', url: helper.repository.url, directory: `apps/stow/helper/stubs/${name}` });
    assert.deepEqual(p.engines, { node: '>=22.0.0' });
    assert.deepEqual(p.files, ['bin', 'README.md', 'LICENSE']);
    assert.deepEqual(p.bin, { [name]: `bin/${name}.mjs` });
    assert.notEqual(p.private, true, 'a stub is published as it is: no private field');
  });

  test(`S241 ${name}: no dependency of any kind and no script of any kind`, () => {
    const p = readJson(`${dir(name)}/package.json`);
    for (const k of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies', 'bundleDependencies', 'scripts']) {
      assert.ok(p[k] === undefined || Object.keys(p[k]).length === 0, k);
    }
  });

  test(`S241 ${name}: LICENSE is the LICENSE of the helper, byte for byte`, () => {
    assert.equal(read(`${dir(name)}/LICENSE`), read('LICENSE'));
  });

  test(`S241 ${name}: README has exactly 3 lines, names stow-mcp and holds the line "npx stow-mcp@<version> connect"`, () => {
    const text = read(`${dir(name)}/README.md`);
    const rows = text.replace(/\n$/, '').split('\n');
    assert.equal(rows.length, 3, JSON.stringify(rows));
    assert.ok(rows.every((r) => r.trim().length > 0), 'no empty line');
    assert.ok(text.includes('stow-mcp'));
    assert.ok(text.includes(readJson('install-lines.json').lines[1]), 'the connect line of install-lines.json');
  });

  test(`S241 ${name}: the bin starts with a node shebang and imports only node: modules (zero dependencies)`, () => {
    const src = read(`${dir(name)}/bin/${name}.mjs`);
    assert.ok(src.startsWith('#!/usr/bin/env node\n'));
    const specs = [...src.matchAll(/(?:^|\n)\s*import\s[^'"\n]*?from\s*['"]([^'"]+)['"]|(?:^|[^.\w])import\s*\(\s*['"]([^'"]+)['"]\s*\)|(?:^|[^.\w])require\s*\(\s*['"]([^'"]+)['"]\s*\)|(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4]);
    for (const s of specs) assert.ok(s.startsWith('node:'), `import ${s}`);
  });

  test(`S241 ${name}: running the bin prints "You typed ${name}. The package is stow-mcp." and the exact lines of install-lines.json on stderr, nothing on stdout, and exits 1`, () => {
    const r = spawnSync(process.execPath, [path.join(HELPER, dir(name), 'bin', `${name}.mjs`)], { encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(r.status, 1);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, expectedText(name));
  });

  test(`S241 ${name}: property (8 argument lists): the answer and the exit code do not depend on the arguments`, () => {
    const argLists = [['connect'], ['--help'], ['--version'], ['install', '--yes'], ['doctor', '--pairing', 'abc'], ['run'], ['x'.repeat(5000)], ['é中 ‮', '']];
    for (const args of argLists) {
      const r = spawnSync(process.execPath, [path.join(HELPER, dir(name), 'bin', `${name}.mjs`), ...args], { encoding: 'utf8', env: { PATH: process.env.PATH } });
      assert.equal(r.status, 1, JSON.stringify(args).slice(0, 40));
      assert.equal(r.stdout, '', JSON.stringify(args).slice(0, 40));
      assert.equal(r.stderr, expectedText(name), JSON.stringify(args).slice(0, 40));
    }
  });

  test(`S241 ${name}: the packed tarball holds exactly LICENSE, README.md, bin/${name}.mjs and package.json`, async () => {
    const env = { ...process.env, npm_config_offline: 'true', npm_config_update_notifier: 'false' };
    const { stdout } = await run('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: path.join(HELPER, dir(name)), env, maxBuffer: 20 * 1024 * 1024 });
    const names = JSON.parse(stdout)[0].files.map((f) => f.path).sort();
    assert.deepEqual(names, ['LICENSE', 'README.md', `bin/${name}.mjs`, 'package.json']);
  });
}

test('S241 S243 the one stub is the look-alike name of the spec and no other folder is under stubs/', async () => {
  const { readdirSync } = await import('node:fs');
  assert.ok(existsSync(path.join(HELPER, 'stubs')), 'helper/stubs exists');
  assert.deepEqual(readdirSync(path.join(HELPER, 'stubs')).sort(), ['stow-mpc']);
});

test('S241 the stubs are not part of the package stow-mcp: its tarball holds no stubs/ file', async () => {
  const env = { ...process.env, npm_config_offline: 'true', npm_config_update_notifier: 'false' };
  const { stdout } = await run('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: HELPER, env, maxBuffer: 20 * 1024 * 1024 });
  const names = JSON.parse(stdout)[0].files.map((f) => f.path);
  assert.deepEqual(names.filter((p) => p.startsWith('stubs/')), []);
});

test('S243 npm blocks the name stowmcp (it differs from stow-mcp only by punctuation): no stub folder, no bin and no package.json for it anywhere under the helper', async () => {
  const { readdirSync, statSync } = await import('node:fs');
  assert.ok(!existsSync(path.join(HELPER, 'stubs', 'stowmcp')), 'stubs/stowmcp is gone');
  const named = [];
  const walk = (d, rel) => {
    for (const e of readdirSync(d)) {
      if (e === 'node_modules') continue;
      const p = path.join(d, e);
      const r = rel ? `${rel}/${e}` : e;
      if (/^stowmcp(\.|$)/.test(e)) named.push(r);
      if (statSync(p).isDirectory()) walk(p, r);
    }
  };
  walk(HELPER, '');
  assert.deepEqual(named, [], 'no file or folder of the helper is named stowmcp');
});
