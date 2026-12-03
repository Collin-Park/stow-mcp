// Group "package": v2.0.1 lane V, rule V5 (gate 3 escape 21): the helper has a `typecheck` script.
//
// The fault: the type check of the helper (tsconfig.json: strict, checkJs over bin and src) was only a sentence in DEVELOPING.md ("use any TypeScript 5 and an
// @types/node folder"). Nobody ran it, so a type error in a repair went unseen until a reader ran tsc by hand.
//
// The rule: `npm run typecheck` in apps/stow/helper runs `tsc -p .` through `npx` with an EXACT TypeScript version and an EXACT @types/node version (no range, no
// `latest`), so the result does not move with the registry. Nothing is added to the published package: no (dev)dependency, no new file in `files`. DEVELOPING.md
// names the script. It is green at HEAD, and it fails on a type error (mutation on a copy).
//
// Why it works: the real script is RUN on the real helper (green) and on a copy of the helper with one type error in a new file (red, naming that file). A script that
// only prints, or that checks nothing, fails the second run; a script with a range or `latest` fails the pin test. The run needs npm and the registry on the first
// use (npx caches the two packages); it is not skipped.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const pkg = JSON.parse(readFileSync(path.join(HELPER, 'package.json'), 'utf8'));
const script = pkg.scripts?.typecheck ?? '';

test('V5 package.json has a typecheck script that runs tsc through npx', () => {
  assert.ok(script, 'scripts.typecheck is missing');
  assert.match(script, /\bnpx\b/);
  assert.match(script, /\btsc\b/);
  assert.match(script, /-p\s+\.|--project\s+\./, 'it checks the project of tsconfig.json (tsc -p .)');
});

test('V5 TypeScript and @types/node are pinned to exact versions in the script', () => {
  const ts = /(?:^|[\s"'=])typescript@(\S+?)(?=[\s"']|$)/.exec(script);
  const types = /(?:^|[\s"'=])@types\/node@(\S+?)(?=[\s"']|$)/.exec(script);
  assert.ok(ts, 'typescript@<version> is missing in the script');
  assert.ok(types, '@types/node@<version> is missing in the script');
  assert.match(ts[1], /^\d+\.\d+\.\d+$/, `typescript is pinned to ${ts[1]}: an exact x.y.z, no range, no tag`);
  assert.match(types[1], /^\d+\.\d+\.\d+$/, `@types/node is pinned to ${types[1]}: an exact x.y.z, no range, no tag`);
  assert.ok(Number(ts[1].split('.')[0]) >= 5, 'TypeScript 5 or newer (the tsconfig uses module nodenext)');
});

test('V5 nothing is added to the published package: no dependency of any kind, no new file in files, no tsconfig in the tarball', () => {
  for (const kind of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    assert.deepEqual(Object.keys(pkg[kind] ?? {}), [], kind);
  }
  assert.deepEqual(pkg.files, ['bin', 'src', 'install-lines.json', 'LICENSE', 'README.md']);
  const packed = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json'], { cwd: HELPER, encoding: 'utf8' }))[0].files.map((f) => f.path);
  assert.ok(!packed.some((f) => /tsconfig|node_modules|package-lock/.test(f)), packed.join(' '));
});

test('V5 DEVELOPING.md names the script and no longer tells a person to find a TypeScript by hand', () => {
  const dev = readFileSync(path.join(HELPER, 'DEVELOPING.md'), 'utf8');
  assert.ok(dev.includes('npm run typecheck'), 'DEVELOPING.md names `npm run typecheck`');
  assert.ok(!dev.includes('use any TypeScript 5'), 'the old sentence is replaced');
});

test('V5 npm run typecheck is green at HEAD', { timeout: 280_000 }, () => {
  const r = spawnSync('npm', ['run', 'typecheck', '--silent'], { cwd: HELPER, encoding: 'utf8', timeout: 270_000 });
  assert.equal(r.status, 0, `exit ${r.status}\n${r.stdout}\n${r.stderr}`);
});

test('V5 mutation: a type error in a copy of the helper makes npm run typecheck fail and names the file', { timeout: 280_000 }, () => {
  const copy = mkdtempSync(path.join(os.tmpdir(), 'stow-typecheck-'));
  try {
    for (const f of ['bin', 'src', 'package.json', 'tsconfig.json', 'install-lines.json']) cpSync(path.join(HELPER, f), path.join(copy, f), { recursive: true });
    writeFileSync(path.join(copy, 'src/zz_type_error.mjs'), "/** @type {number} */\nexport const answer = 'not a number';\n");
    const r = spawnSync('npm', ['run', 'typecheck', '--silent'], { cwd: copy, encoding: 'utf8', timeout: 270_000 });
    assert.notEqual(r.status, 0, 'a type error must fail the script');
    assert.ok(`${r.stdout}${r.stderr}`.includes('zz_type_error.mjs'), `the output names the file:\n${r.stdout}\n${r.stderr}`);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});
