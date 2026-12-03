// Group "package": npm publish fixes N1 (legal name), N2 (package.json fields) and N3 (the README of the npm page).
// Spec-link S235, S236, S237; decisions `drafts/npm-publish.md`. This file is part of the PUBLIC SUBSET (S238): it reads only files of the helper folder.
//
// Why it works: each rule is judged on what a stranger sees on the npm page (the license line, the author, the links, the lines to type) and every
// reader (wrong-name finder, forbidden-word finder, line finder) is first tried on small good and bad texts, so a reader that finds nothing fails here.
// The values come from `install-lines.json`, `package.json` and the real `help` output, never from a copy typed in this file, except the ONE default
// `Collin-Park/stow-mcp` (S236).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const read = (rel) => readFileSync(path.join(HELPER, rel), 'utf8');
const pkg = () => JSON.parse(read('package.json'));
const lines = () => JSON.parse(read('install-lines.json'));

/** The ONE place of the default owner and repository name in the tests (S236). */
const DEFAULT_REPO = 'Collin-Park/stow-mcp';
const LEGAL_NAME = 'PPV Enterprises LLC';

/** `{ owner, repo }` from a `repository.url` such as `git+https://github.com/Owner/name.git`. */
function parseRepoUrl(url) {
  const m = /^git\+https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\.git$/.exec(url);
  assert.ok(m, `repository.url is not git+https://github.com/<owner>/<name>.git: ${url}`);
  return { owner: m[1], repo: m[2], slug: `${m[1]}/${m[2]}` };
}

// ---------------------------------------------------------------- N1 S235 legal name

/** The wrong forms of the operator name: the singular, with no s after the second word (typed in two pieces so that this file is not a hit itself). */
const WRONG_NAME = new RegExp('PPV ' + 'Enterprise(?!s)', 'g');
const wrongHits = (text) => [...text.matchAll(WRONG_NAME)].map((m) => m[0]);

test('S235 control: the wrong-name reader finds the singular name with or without LLC and accepts the right one', () => {
  assert.equal(wrongHits('Copyright (c) 2026 PPV ' + 'Enterprise LLC').length, 1);
  assert.equal(wrongHits('Made by PPV ' + 'Enterprise.').length, 1);
  assert.equal(wrongHits('PPV ' + 'Enterprise, PPV ' + 'Enterprise LLC').length, 2);
  assert.equal(wrongHits(`Copyright (c) 2026 ${LEGAL_NAME}`).length, 0);
  assert.deepEqual(wrongHits('PPV Enterprises'), []);
});

test('S235 LICENSE has the line "Copyright (c) 2026 PPV Enterprises LLC" and the MIT text', () => {
  const license = read('LICENSE');
  assert.ok(license.split('\n').includes(`Copyright (c) 2026 ${LEGAL_NAME}`), 'the copyright line names the legal operator');
  assert.ok(license.startsWith('MIT License'));
  assert.ok(license.includes('Permission is hereby granted, free of charge'));
});

test('S235 package.json "author" is exactly the legal name', () => {
  assert.equal(pkg().author, LEGAL_NAME);
});

test('S235 no file of the helper folder holds the singular operator name (src, bin, tests, README, release files, stubs)', () => {
  const hits = [];
  const walk = (dir) => {
    for (const n of readdirSync(dir)) {
      if (n === 'node_modules' || n === '.git') continue;
      const p = path.join(dir, n);
      if (statSync(p).isDirectory()) { walk(p); continue; }
      if (statSync(p).size > 4 * 1024 * 1024) continue;
      const found = wrongHits(readFileSync(p, 'utf8'));
      if (found.length > 0) hits.push(path.relative(HELPER, p));
    }
  };
  walk(HELPER);
  assert.deepEqual(hits, []);
});

// ---------------------------------------------------------------- N2 S236 package.json fields

test('S236 repository is the public repository of the release, with the directory of the helper', () => {
  assert.deepEqual(pkg().repository, { type: 'git', url: `git+https://github.com/${DEFAULT_REPO}.git`, directory: 'apps/stow/helper' });
});

test('S236 homepage is the repository README and bugs is the issues page (strings)', () => {
  assert.equal(pkg().homepage, `https://github.com/${DEFAULT_REPO}#readme`);
  assert.equal(pkg().bugs, `https://github.com/${DEFAULT_REPO}/issues`);
});

test('S236 homepage and bugs are derived from repository.url: the owner and name stand in ONE place', () => {
  const p = pkg();
  const { slug } = parseRepoUrl(p.repository.url);
  assert.equal(p.homepage, `https://github.com/${slug}#readme`);
  assert.equal(p.bugs, `https://github.com/${slug}/issues`);
});

test('S236 control: parseRepoUrl reads a changed owner and refuses a url that is not a git+https GitHub url', () => {
  assert.equal(parseRepoUrl('git+https://github.com/Someone-Else/stow-mcp.git').slug, 'Someone-Else/stow-mcp');
  assert.throws(() => parseRepoUrl('https://github.com/Someone-Else/stow-mcp'));
  assert.throws(() => parseRepoUrl('git+ssh://github.com/x/y.git'));
});

test('S236 the development package stays private, MIT, with the tarball allowlist unchanged', () => {
  const p = pkg();
  assert.equal(p.private, true);
  assert.equal(p.license, 'MIT');
  assert.deepEqual(p.files, ['bin', 'src', 'install-lines.json', 'LICENSE', 'README.md']);
});

// ---------------------------------------------------------------- N3 S237 README for the npm page

const README = () => read('README.md');
const normalized = (line) => line.trim().replace(/^>\s*/, '').replace(/^[-*]\s+/, '').replace(/^`+|`+$/g, '').trim();
/** The lines of the README as a stranger reads them, one by one, without markdown marks at the start and the end. */
const readmeLines = () => README().split('\n').map(normalized);
const windowsConnectLine = () => lines().lines[1].replace(/^npx /, 'npx.cmd ');

/** The sections ("## ...") with their body text. */
function sectionsOf(text) {
  const out = [];
  let cur = null;
  for (const line of text.split('\n')) {
    const m = /^## (.+?)\s*$/.exec(line);
    if (m) { cur = { title: m[1], body: [] }; out.push(cur); continue; }
    if (cur) cur.body.push(line);
  }
  return out.map((s) => ({ title: s.title, body: s.body.join('\n') }));
}

test('S237 the README is titled with the unscoped name (the public run skips the S195 test that reads DEVELOPING.md too)', () => {
  assert.equal(README().split('\n')[0], '# stow-mcp');
});

test('S237 the README has the five sections in this order', () => {
  const titles = sectionsOf(README()).map((s) => s.title);
  const want = ['What you need', 'Install and connect', 'Commands', 'What it sends and does not send', 'Source and problems'];
  let at = -1;
  for (const w of want) {
    const i = titles.indexOf(w, at + 1);
    assert.ok(i > at, `section "${w}" comes after the previous one; sections: ${JSON.stringify(titles)}`);
    at = i;
  }
});

test('S237 the start says what the package is (a helper between an AI program and the Stow app on an Android phone) and "What you need" says what is needed', () => {
  const text = README();
  const intro = text.slice(0, text.indexOf('\n## '));
  for (const word of ['Stow app', 'Android phone', 'AI']) assert.ok(intro.includes(word), `the first paragraphs name "${word}"`);
  const need = sectionsOf(text).find((s) => s.title === 'What you need');
  assert.ok(need, 'section "What you need"');
  for (const word of ['Stow app', 'Node 22 or newer', 'same Wi-Fi']) assert.ok(need.body.includes(word), `"What you need" names "${word}"`);
});

test('S237 the exact lines of install-lines.json are in the README as lines of their own: macOS and Linux, Windows, and the check line', () => {
  const have = new Set(readmeLines());
  const l = lines();
  const want = [...l.lines, l.windowsCmdNote, windowsConnectLine(), l.confirmLine];
  assert.deepEqual(want.map((w) => have.has(w)), want.map(() => true), `missing: ${want.filter((w) => !have.has(w)).join(' | ')}`);
});

test('S237 the lines come in the order cd, then npx: "cd ~" before the macOS line, "cd /d %USERPROFILE%" before the Windows line', () => {
  const rows = readmeLines();
  const l = lines();
  const at = (s) => rows.indexOf(s);
  assert.ok(at(l.lines[0]) >= 0 && at(l.lines[0]) < at(l.lines[1]), 'cd ~ then the npx line');
  assert.ok(at(l.windowsCmdNote) >= 0 && at(l.windowsCmdNote) < at(windowsConnectLine()), 'cd /d then the npx.cmd line');
});

test('S237 every command that `help` lists is written with its exact prefix "npx stow-mcp@<version> <command>"', () => {
  const r = spawnSync(process.execPath, [path.join(HELPER, 'bin/stow-mcp.mjs'), 'help'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: HELPER } });
  const m = /one of: ([^.]+)\./.exec(r.stdout + r.stderr);
  assert.ok(m, `help output: ${r.stdout}${r.stderr}`);
  const commands = m[1].split(', ');
  assert.deepEqual(commands, ['connect', 'install', 'run', 'list', 'remove', 'set-address', 'doctor', 'uninstall', 'version', 'help']);
  const text = README();
  const missing = commands.filter((c) => !text.includes(`npx stow-mcp@${lines().version} ${c}`));
  assert.deepEqual(missing, [], 'commands without their exact prefix');
});

test('S237 every npx and npx.cmd line names stow-mcp with the exact version: no @latest, no placeholder, no --yes, no unpinned name', () => {
  const text = README();
  const version = lines().version;
  const uses = [...text.replace(lines().confirmLine, '').matchAll(/npx(?:\.cmd)?\s+(\S+)/g)].map((m) => m[1]);
  assert.ok(uses.length >= 10, `the README has npx lines (${uses.length})`);
  for (const u of uses) assert.ok(u === `stow-mcp@${version}` || u.startsWith('--registry='), `npx line names ${u}`);
  assert.ok(!/@latest|stow-mcp@</.test(text), 'no @latest and no @<placeholder>');
  assert.ok(!/npx(\.cmd)?\s+(--yes|-y)\b/.test(text), 'no --yes');
  const versions = new Set([...text.matchAll(/stow-mcp@([^\s`),;]+)/g)].map((m) => m[1].replace(/\.$/, '')));
  assert.deepEqual([...versions], [version], 'one version in the whole README');
});

test('S237 "What it sends and does not send" has at least two list items', () => {
  const s = sectionsOf(README()).find((x) => x.title === 'What it sends and does not send');
  assert.ok(s, 'the section exists');
  const items = s.body.split('\n').filter((l) => /^\s*[-*]\s+\S/.test(l));
  assert.ok(items.length >= 2, `${items.length} list items`);
});

test('S237 "Source and problems" holds the repository link and the issues link of package.json (derived, S236)', () => {
  const { slug } = parseRepoUrl(pkg().repository.url);
  const s = sectionsOf(README()).find((x) => x.title === 'Source and problems');
  assert.ok(s, 'the section exists');
  assert.ok(s.body.includes(`https://github.com/${slug}`), 'source link');
  assert.ok(s.body.includes(`https://github.com/${slug}/issues`), 'issues link');
});

/** Pieces of the private names, joined here so that this file is not a hit of the scan of the exported tree (S239). */
const P = ['col', 'lin'].join('');
const K = ['ke', 'on'].join('');
const MB = ['M', 'BP'].join('');

/** What a stranger must never read on the npm page. Each entry: [label, regular expression]. */
const FORBIDDEN = [
  ['internal path', /apps\/|docs\/|mobile\/|\.\.\//],
  ['person or host name', new RegExp(`${P}|\\b${K}\\b`, 'i')],
  ['host name', /\b(sambashare|ppv2?)\b/],
  ['device name', new RegExp(`\\b${MB}\\b|\\bMacBook\\b`)],
  ['IPv4 address', /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/],
  ['e-mail address', /[\w.+-]+@[\w-]+(\.[\w-]+)*\.[A-Za-z]{2,}\b/],
  ['sentence that becomes false', /not on google play|not (yet )?(released|published)|coming soon|private package|skeleton|not implemented|\bTODO\b|\bTBD\b/i],
];
const forbiddenIn = (text) => FORBIDDEN.filter(([, re]) => re.test(text)).map(([label]) => label);

test('S237 control: the forbidden-word reader finds each kind and accepts the real lines', () => {
  assert.deepEqual(forbiddenIn('see apps/stow/helper'), ['internal path']);
  assert.deepEqual(forbiddenIn(`run it on ${P}-server`), ['person or host name']);
  assert.deepEqual(forbiddenIn(`the laptop ${P}-${MB}`), ['person or host name', 'device name']);
  assert.deepEqual(forbiddenIn(`use 192.168.${4}.12 here`), ['IPv4 address']);
  assert.deepEqual(forbiddenIn('write to hello@example.com'), ['e-mail address']);
  assert.deepEqual(forbiddenIn('the box ppv2 and sambashare'), ['host name']);
  assert.deepEqual(forbiddenIn('It is not on Google Play yet.'), ['sentence that becomes false']);
  assert.deepEqual(forbiddenIn('npx stow-mcp@0.1.0 connect\ncd /d %USERPROFILE%\nAddresses look like 192.168.x.x or 10.x.x.x.'), []);
});

test('S237 the README holds no internal path, host, device or person name, address, e-mail address, or sentence that becomes false (the owner name inside the repository links of package.json is the one allowed place)', () => {
  const { slug } = parseRepoUrl(pkg().repository.url);
  assert.deepEqual(forbiddenIn(README().replaceAll(slug, 'OWNER/REPO')), []);
});

test('S237 the README still names every command and holds no skeleton text (S181 stays)', () => {
  const readme = README();
  for (const command of ['connect', 'install', 'run', 'list', 'remove', 'set-address', 'doctor', 'uninstall']) assert.match(readme, new RegExp(`\\b${command}\\b`), command);
});
