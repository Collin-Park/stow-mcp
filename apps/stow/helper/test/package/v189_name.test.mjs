// Group "package": v1.8.9 name round (spec-link S195, decisions R1, R2, R4): the package is the UNSCOPED `stow-mcp`.
// The strings are typed here on purpose: they are the decision, not a copy of the code under test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const STOW = path.dirname(HELPER); // apps/stow
const read = (rel) => readFileSync(path.join(HELPER, rel), 'utf8');
const pkg = () => JSON.parse(read('package.json'));
const lines = () => JSON.parse(read('install-lines.json'));

/** The scope text, in two pieces so that this file does not hold it itself. */
const SCOPE_TEXT = '@ppv' + '/';
const HISTORY_FILE = 'docs/spec-link-appendix.md';
const HISTORY_HEADINGS = ['### Id mapping, v1.2.1 to v1.3', '### Sections 3.1, 3.4, 4.2, 4.4, 4.5 of v1.2.1'];
const SKIPPED_DIRS = new Set(['node_modules', 'build', '.dart_tool', '.git', 'Pods', '.gradle', '.idea', '.pub-cache']);

/** Every readable text file under [root] (not in a skipped folder, not over 3 MB, not binary): relative path -> lines. */
function textFilesUnder(root) {
  const out = new Map();
  const walk = (dir, rel) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      const relPath = rel === '' ? name : `${rel}/${name}`;
      const st = statSync(full, { throwIfNoEntry: false });
      if (!st) continue;
      if (st.isDirectory()) {
        if (!SKIPPED_DIRS.has(name)) walk(full, relPath);
      } else if (st.isFile() && st.size <= 3 * 1024 * 1024) {
        const buf = readFileSync(full);
        if (buf.subarray(0, 4096).includes(0)) continue;
        out.set(relPath, buf.toString('utf8').split('\n'));
      }
    }
  };
  walk(root, '');
  return out;
}

/** The places `file:line` where [files] hold the scope text, the two history sections excepted. */
function scopeHits(files) {
  const hits = [];
  for (const [file, ls] of files) {
    let heading = '';
    ls.forEach((line, i) => {
      if (line.startsWith('#')) heading = line;
      if (!line.includes(SCOPE_TEXT)) return;
      const history = file === HISTORY_FILE && HISTORY_HEADINGS.some((h) => heading.startsWith(h));
      if (!history) hits.push(`${file}:${i + 1}`);
    });
  }
  return hits;
}

// ================================================================ the name (R1)

test('S195 package.json: name stow-mcp (no scope), version 0.1.0, the only bin is stow-mcp', () => {
  const p = pkg();
  assert.equal(p.name, 'stow-mcp');
  assert.equal(p.version, '0.1.0');
  assert.deepEqual(Object.keys(p.bin), ['stow-mcp']);
});

test('S195 install-lines.json: exactly these keys (no scope key, no integrity: S204) and these values', () => {
  const l = lines();
  assert.deepEqual(Object.keys(l).sort(), ['confirmLine', 'helpLine', 'lines', 'name', 'version', 'windowsCmdNote']);
  assert.equal(l.name, 'stow-mcp');
  assert.equal(l.version, '0.1.0');
  assert.deepEqual(l.lines, ['cd ~', 'npx stow-mcp@0.1.0 connect']);
  assert.equal(l.confirmLine, 'npx must say it will install stow-mcp@0.1.0. If it shows any other name, answer n.');
  assert.equal(l.windowsCmdNote, 'cd /d %USERPROFILE%');
  assert.equal(l.helpLine, 'npx --registry=https://registry.npmjs.org/ stow-mcp@0.1.0 connect');
});

test('S195 the name of package.json is the name of install-lines.json (one name, two files)', () => {
  assert.equal(pkg().name, lines().name);
});

test('S195 no line, no confirm line, no help line and no package name holds "/stow-mcp", "@/" or the scope text', () => {
  const l = lines();
  for (const s of [pkg().name, l.name, ...l.lines, l.confirmLine, l.helpLine]) {
    assert.ok(!s.includes('/stow-mcp'), s);
    assert.ok(!s.includes('@/'), s);
    assert.ok(!s.includes(SCOPE_TEXT), s);
  }
});

test('S195 the source of the helper does not hold the pinned package name: it reads install-lines.json', () => {
  const files = textFilesUnder(HELPER);
  const hits = [];
  for (const [file, ls] of files) {
    if (!/^(src|bin)\//.test(file) || /^src\/vendor\//.test(file)) continue;
    ls.forEach((line, i) => { if (/stow-mcp@/.test(line)) hits.push(`${file}:${i + 1}`); });
  }
  assert.deepEqual(hits, []);
});

test('S195 README.md and DEVELOPING.md are titled with the unscoped name', () => {
  assert.equal(read('README.md').split('\n')[0], '# stow-mcp');
  assert.equal(read('DEVELOPING.md').split('\n')[0], '# Developing stow-mcp (not part of the published package)');
});

// ================================================================ the scope is nowhere (R2)

test('S195 the scanner finds the scope text, skips the two history sections and no other place', () => {
  const files = new Map([
    [HISTORY_FILE, ['## x', '### Id mapping, v1.2.1 to v1.3', `old ${SCOPE_TEXT}stow-mcp`, '### Next', `new ${SCOPE_TEXT}stow-mcp`]],
    ['docs/spec-link.md', ['### Id mapping, v1.2.1 to v1.3', `x ${SCOPE_TEXT}y`]],
    ['helper/README.md', [`# ${SCOPE_TEXT}stow-mcp`]],
    ['ok.md', ['hello@ppv.example', '@ppv alone']],
  ]);
  assert.deepEqual(scopeHits(files), [`${HISTORY_FILE}:5`, 'docs/spec-link.md:2', 'helper/README.md:1']);
});

test('S195 no file of apps/stow holds the scope text (history sections of the appendix excepted)', () => {
  const files = textFilesUnder(STOW);
  assert.ok(files.has('docs/spec-link.md') && files.has('helper/package.json') && files.has('mobile/pubspec.yaml'), 'the scan saw the tree');
  assert.deepEqual(scopeHits(files), []);
});
