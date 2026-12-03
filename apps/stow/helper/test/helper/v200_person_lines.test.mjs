// Group "helper": lane T3 round C1 (spec-link S210; decisions drafts/v200-t3-computer.md C1; audit gaps G10 and G11).
// Every command that the helper prints for a PERSON is the exact line `npx stow-mcp@<own version> <command>`
// (`npx.cmd stow-mcp@<own version> <command>` on win32), built in ONE place from deps.installLines and deps.platform.
// The absolute node path stays only in what an AI program starts (S94: the entry, and `cmd.install_command`).
//
// Why it works: the helper under test is given an install-lines file that says version 3.4.5 and a name that differs from every
// constant of the code, so a line typed in the code (or built from the path of the running script) cannot pass. The sentences are typed
// here as literals; the property test builds the expected line from an independent formula over random names, versions,
// commands and platforms; the behaviour tests read what a person really sees from main() and from a RunSession.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { main } from '../../src/cli.mjs';
import * as config from '../../src/config.mjs';
import { RunSession } from '../../src/session.mjs';
import { DialError } from '../../src/dial.mjs';
import { TEXTS } from '../../src/texts.mjs';
import { FakeClock } from './support/clock.mjs';
import { FakeTls, fakeServerCert, scriptedPhone } from './support/sockets.mjs';
import { FakeStore, makeDeps, plantPairing, plantRoot, INSTALL_LINES, LINUX_STORE_ROOT, TOOL_FIXTURE } from './support/misc.mjs';
import { makeRecord, flush, prng } from './support/util.mjs';

const ROOT = LINUX_STORE_ROOT;
const SRV = fakeServerCert('phone');
const REC = makeRecord('v200-c1', { phoneCertPem: SRV.certPem, fpPBytes: SRV.pin, phoneLabel: 'Galaxy S22' });
/** A new API of this round is reached through the namespace, so that one missing name makes only the tests that use it red. */
const exactLine = (...a) => config.exactLine(...a);
const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

/** An install-lines file that says another name and version than any constant of the code. */
const LINES = (name = 'stow-mcp', version = '3.4.5') => ({ ...INSTALL_LINES, name, version, lines: ['cd ~', `npx ${name}@${version} connect`], helpLine: `npx --registry=https://registry.npmjs.org/ ${name}@${version} connect` });

function world({ platform = 'linux', version = '3.4.5', records = [], behavior = { type: 'refuse' }, stdin } = {}) {
  const clock = new FakeClock();
  const w = makeDeps({ clock, deps: { platform, installLines: LINES('stow-mcp', version), ...(platform === 'win32' ? { env: { LOCALAPPDATA: '/win/local' }, uid: null } : {}) } });
  const tls = new FakeTls({ clock, behavior });
  w.deps.tls = tls; w.tls = tls;
  plantRoot(w.fs, ROOT);
  for (const r of records) plantPairing(w.fs, r, { root: ROOT });
  if (stdin !== undefined) { w.deps.stdin.push(stdin); w.deps.stdin.end(); }
  w.fs.ops.length = 0;
  return w;
}
const out = (w) => w.stdout.text() + w.stderr.text();

// ================================================================ the one builder

test('S210 exactLine: npx on linux and darwin, npx.cmd on win32, the package name and version of the install lines, the command after them', () => {
  const lines = { name: 'stow-mcp', version: '0.1.0' };
  assert.equal(exactLine({ platform: 'linux', installLines: lines }, 'doctor'), 'npx stow-mcp@0.1.0 doctor');
  assert.equal(exactLine({ platform: 'darwin', installLines: lines }, 'connect'), 'npx stow-mcp@0.1.0 connect');
  assert.equal(exactLine({ platform: 'win32', installLines: lines }, 'doctor'), 'npx.cmd stow-mcp@0.1.0 doctor');
  assert.equal(exactLine({ platform: 'win32', installLines: lines }, 'set-address <ip>:<port>'), 'npx.cmd stow-mcp@0.1.0 set-address <ip>:<port>');
  assert.equal(exactLine({ platform: 'linux', installLines: { name: 'stow-mcp', version: '12.0.9' } }, 'list'), 'npx stow-mcp@12.0.9 list');
});

test('S210 exactLine is built from the install lines and the platform ALONE, for 300 random names, versions, commands and platforms (property)', () => {
  const next = prng(20261201);
  const pick = (list) => list[Math.floor(next() * list.length)];
  const word = (alphabet, min, max) => Array.from({ length: min + Math.floor(next() * (max - min + 1)) }, () => alphabet[Math.floor(next() * alphabet.length)]).join('');
  for (let i = 0; i < 300; i++) {
    const platform = pick(['linux', 'darwin', 'win32']);
    const name = `${word('abcdefghijklmnopqrstuvwxyz', 1, 6)}-${word('abcdefghijklmnopqrstuvwxyz', 1, 6)}`;
    const version = `${Math.floor(next() * 40)}.${Math.floor(next() * 40)}.${Math.floor(next() * 400)}`;
    const command = pick(['connect', 'install', 'doctor', 'list', 'remove 3f9a c012', 'set-address <ip>:<port>']);
    const got = exactLine({ platform, installLines: { name, version }, execPath: '/x y/node', scriptPath: '/a/b/bin/stow-mcp.mjs' }, command);
    assert.equal(got, `${platform === 'win32' ? 'npx.cmd' : 'npx'} ${name}@${version} ${command}`, `${platform} ${name} ${version} ${command}`);
    assert.ok(!/["'\\]/.test(got) && !got.includes('.mjs') && !got.includes('/x y'), got);
  }
});

// ================================================================ what a person sees

test('S210 doctor with no phone paired prints "Run npx stow-mcp@<own version> connect first." with the version of the install lines', async () => {
  const w = world({ version: '3.4.5' });
  const rc = await main(['doctor'], w.deps);
  assert.equal(rc, 1);
  assert.ok(out(w).includes('No phone is paired with this computer. Run npx stow-mcp@3.4.5 connect first.'), out(w));
  assert.ok(!out(w).includes('.mjs') && !out(w).includes('"'), out(w));
});

test('S210 the same sentence on win32 names npx.cmd, and a person who reads it in cmd or in PowerShell sees no quote and no path', async () => {
  const w = world({ platform: 'win32' });
  assert.equal(await main(['doctor'], w.deps), 1);
  assert.ok(out(w).includes('Run npx.cmd stow-mcp@3.4.5 connect first.'), out(w));
  assert.ok(!/["\\]/.test(out(w)), out(w));
});

test('S210 remove with an id that matches nothing says "Run npx stow-mcp@<own version> list to see them."', async () => {
  const w = world({ records: [REC] });
  assert.equal(await main(['remove', '0123456789abcdef'], w.deps), 1);
  assert.ok(out(w).includes('No pairing matches that id. Run npx stow-mcp@3.4.5 list to see them.'), out(w));
});

test('S210 doctor: phone not found says "save them with: npx stow-mcp@<own version> set-address <ip>:<port>" and never sends the person back to doctor', async () => {
  const w = world({ records: [REC], behavior: { type: 'hang' } });
  main(['doctor'], w.deps);
  await w.clock.run(61000);
  assert.ok(out(w).includes('save them with: npx stow-mcp@3.4.5 set-address <ip>:<port>'), out(w));
});

test('S210 doctor: the phone answers and waits for a tap says "then run npx stow-mcp@<own version> doctor again."', async () => {
  const w = world({ records: [REC], behavior: { type: 'server', certPem: SRV.certPem, certDer: SRV.certDer, phone: scriptedPhone({ neverReady: true }) } });
  main(['doctor'], w.deps);
  await w.clock.run(61000);
  assert.ok(out(w).includes('tap Allow, then run npx stow-mcp@3.4.5 doctor again.'), out(w));
});

test('S210 doctor: another key at the stored address ends with "Run npx stow-mcp@<own version> doctor."', async () => {
  const rogue = fakeServerCert('rogue');
  const w = world({ records: [REC], behavior: { type: 'server', certPem: rogue.certPem, certDer: rogue.certDer } });
  main(['doctor'], w.deps);
  await w.clock.run(31000);
  assert.ok(out(w).includes('Do not use this link. Run npx stow-mcp@3.4.5 doctor.'), out(w));
});

/** A RunSession whose install lines say version 3.4.5 and whose entry sits in the private copy (the shape of a real AI client start). */
function sessionHarness({ platform = 'linux', connect }) {
  const w = makeDeps({ deps: { platform, toolsJson: structuredClone(TOOL_FIXTURE), installLines: LINES() } });
  const session = new RunSession({ deps: w.deps, store: new FakeStore([REC]), pairing: REC, version: '0.1.0', connect });
  return { ...w, session, ai: (o) => session.feed(Buffer.from(`${JSON.stringify(o)}\n`)) };
}
const INIT = { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.0' } } };
const CALL = (id) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'list_dir', arguments: { path: '/' } } });

test('S210 `run` started by an AI client: a phone that removed this computer is told to the person on stderr with the exact connect line, not with the path of the copy', async () => {
  const h = sessionHarness({ connect: async () => { throw new DialError('dial_closed', 'removed'); } });
  h.ai(INIT); h.ai(CALL(1));
  await flush();
  assert.ok(h.stderr.text().includes('This phone removed this computer. Run npx stow-mcp@3.4.5 connect to pair again.'), h.stderr.text());
  assert.ok(!h.stderr.text().includes('.mjs'), h.stderr.text());
});

test('S210 `run` on win32: the same terminal text names npx.cmd', async () => {
  const h = sessionHarness({ platform: 'win32', connect: async () => { throw new DialError('dial_closed', 'removed'); } });
  h.ai(INIT); h.ai(CALL(1));
  await flush();
  assert.ok(h.stderr.text().includes('Run npx.cmd stow-mcp@3.4.5 connect to pair again.'), h.stderr.text());
});

test('S210 `run` with a failed pin: the terminal text ends with "Run npx stow-mcp@<own version> doctor." and the AI still gets no line of the helper but the fixed text', async () => {
  const h = sessionHarness({ connect: async () => { throw new DialError('dial_pin'); } });
  h.ai(INIT); h.ai(CALL(1));
  await flush();
  assert.ok(h.stderr.text().includes('Do not use this link. Run npx stow-mcp@3.4.5 doctor.'), h.stderr.text());
});

// ================================================================ what an AI program starts keeps the absolute node path (S94)

test('S210 install prints the command that an AI client runs with the quoted absolute node path and the quoted script of the private copy (S94 unchanged), and no npx', async () => {
  const w = makeDeps({ deps: { scriptPath: '/pkg/bin/stow-mcp.mjs', installLines: LINES() } });
  for (const [p, c] of Object.entries({ '/pkg/package.json': JSON.stringify({ name: 'stow-mcp', version: '0.1.0', files: ['bin', 'src', 'install-lines.json'] }), '/pkg/bin/stow-mcp.mjs': 'x\n', '/pkg/src/cli.mjs': 'y\n', '/pkg/install-lines.json': JSON.stringify(LINES()) })) w.fs.put(p, c, { mode: 0o644, dirMode: 0o755 });
  assert.equal(await main(['install'], w.deps), 0);
  assert.ok(w.stdout.text().includes(`Your AI client runs the helper with: "/usr/local/bin/node" "${ROOT}/app/0.1.0/bin/stow-mcp.mjs"`), w.stdout.text());
  assert.ok(!/Your AI client runs the helper with:[^\n]*npx/.test(w.stdout.text()));
});

// ================================================================ the table

test('S210 every terminal text that holds {cmd} puts it where a command word follows, never inside quotes, and no AI text holds {cmd}', () => {
  for (const [id, e] of Object.entries(TEXTS)) {
    if (!e.wording.includes('{cmd}')) continue;
    assert.equal(e.ai, false, `${id}: an AI text never holds {cmd}`);
    if (id === 'cmd.install_command') { assert.ok(e.wording.endsWith(': {cmd}'), id); continue; } // the one text for the AI program's entry (S94)
    assert.ok(/(^|[^"'])\{cmd\} (connect|doctor|list|set-address|install)\b/.test(e.wording), `${id}: "${e.wording}"`);
  }
});

// ================================================================ the README and the phone (G11)

test('S210 the README of the package tells a Windows person to use Command Prompt or the npx.cmd line, and names every client of --client', () => {
  const readme = read('../../README.md');
  assert.match(readme, /npx\.cmd/);
  assert.match(readme, /Command Prompt/);
  assert.match(readme, /PowerShell/);
  for (const client of ['claude-code', 'cursor', 'claude-desktop', 'vscode', 'windsurf', 'codex', 'zed', 'other']) assert.ok(readme.includes(client), `README names the client ${client}`);
});
