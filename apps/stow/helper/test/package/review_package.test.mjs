// Group "package": checker v1.5, release files and the packed README (spec S181). Written from review findings SC-2, SC-3, SC-5
// (supply-chain) and F9 (helper-product). The workflow is read as text (no YAML parser in the package): jobs are the keys at
// two spaces of indentation under `jobs:`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const read = (rel) => readFileSync(path.join(HELPER, rel), 'utf8');

function jobsOf(yml) {
  const at = yml.search(/^jobs:\s*$/m);
  assert.ok(at >= 0, 'the workflow has a jobs section');
  const body = yml.slice(at).split('\n').slice(1);
  const jobs = {};
  let name = null;
  for (const line of body) {
    const m = /^  ([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (m) { name = m[1]; jobs[name] = []; continue; }
    if (name !== null) jobs[name].push(line);
  }
  return Object.fromEntries(Object.entries(jobs).map(([k, v]) => [k, v.join('\n')]));
}
const WORKFLOW = () => read('release/stow-mcp-release.yml');

// ---------------------------------------------------------------- S181 test and publish are different jobs (SC-2)
test('S181 the release workflow has a test job and a separate publish job', () => {
  const jobs = jobsOf(WORKFLOW());
  assert.ok(Object.keys(jobs).length >= 2, `jobs: ${Object.keys(jobs)}`);
});

test('S181 id-token: write is held only by the stage jobs (one per package, S241), and none of them runs a test file of the repository', () => {
  const jobs = jobsOf(WORKFLOW());
  const withToken = Object.entries(jobs).filter(([, body]) => /id-token:\s*write/.test(body));
  assert.deepEqual(withToken.map(([n]) => n), ['publish', 'publish-stow-mpc', 'publish-stowmcp']);
  for (const [name, body] of withToken) {
    assert.ok(!/node --test|npm (run )?test|npm run /.test(body), `${name} runs repository test code with the token`);
    assert.ok(/npm stage publish/.test(body), `${name} is a job that stages a package`);
    assert.ok(/^\s+needs:/m.test(body), `${name} waits for the test job`);
  }
  assert.ok(!Object.keys(jobs).filter((n) => !withToken.some(([w]) => w === n)).some((n) => /npm stage publish/.test(jobs[n])), 'a job without the token does not stage');
});

test('S181 the job that runs the tests has no id-token permission and no environment secret', () => {
  const jobs = jobsOf(WORKFLOW());
  const testers = Object.entries(jobs).filter(([, body]) => /node --test|npm (run )?test/.test(body));
  assert.ok(testers.length >= 1, 'a job runs the tests');
  for (const [name, body] of testers) {
    assert.ok(!/id-token:/.test(body), `${name} must not ask for an id-token`);
    assert.ok(!/secrets\./.test(body), `${name} must not read a secret`);
  }
});

test('S181 every job has a timeout-minutes', () => {
  for (const [name, body] of Object.entries(jobsOf(WORKFLOW()))) assert.ok(/timeout-minutes:\s*\d+/.test(body), `${name} has no timeout-minutes`);
});

test('S181 the release removes "private": true before it stages (npm refuses to publish a private package)', () => {
  const jobs = jobsOf(WORKFLOW());
  const body = jobs.publish;
  assert.ok(/npm stage publish/.test(body), 'the job publish stages stow-mcp');
  const before = body.slice(0, body.indexOf('npm stage publish'));
  assert.ok(/run:.*\bprivate\b/.test(before) || /run: \|[\s\S]*\bprivate\b/.test(before), 'a step before the stage step removes the private field');
  assert.equal(JSON.parse(read('package.json')).private, true, 'the development package stays private');
});

// ---------------------------------------------------------------- S181 license and README (SC-5, F9)
test('S181 the package has a LICENSE file with text and a license field (the files allowlist names LICENSE)', () => {
  assert.ok(existsSync(path.join(HELPER, 'LICENSE')), 'LICENSE is missing');
  assert.ok(read('LICENSE').trim().length > 100, 'LICENSE has no text');
  const license = JSON.parse(read('package.json')).license;
  assert.equal(typeof license, 'string');
  assert.ok(license.length > 0);
});

test('S181 the packed README is for a user: no "skeleton", no "not implemented", and it names every command', () => {
  const readme = read('README.md');
  assert.ok(!/skeleton/i.test(readme), 'the README still says skeleton');
  assert.ok(!/not implemented/i.test(readme), 'the README still says not implemented');
  for (const command of ['connect', 'install', 'run', 'list', 'remove', 'set-address', 'doctor', 'uninstall']) {
    assert.ok(new RegExp(`\\b${command}\\b`).test(readme), `the README does not name ${command}`);
  }
});
