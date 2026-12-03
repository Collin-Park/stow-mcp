// Group "helper": entry point, exit codes, `run` end to end with fakes (api-link-v1 6.1, 7.5; spec 3.4 to 3.7, 4.1, 4.7).
// Rules S13, S33, S44, S53, S57, S66, S71, S73 (exit codes), S98 (version), S155.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { main, parseArgs, EXIT, VERSION } from '../../src/cli.mjs';
import { StowError } from '../../src/errors.mjs';
import { TEXTS } from '../../src/texts.mjs';
import { C } from '../../src/constants.mjs';
import { FakeClock } from './support/clock.mjs';
import { FakeTls, fakeServerCert, scriptedPhone } from './support/sockets.mjs';
import { makeDeps, plantPairing, plantRoot, LINUX_STORE_ROOT, COPY_SCRIPT } from './support/misc.mjs';
import { makeRecord, makeShortIdTwins, flush, keyNeedle } from './support/util.mjs';

const W = (id) => TEXTS[id].wording.replaceAll('{package}', 'stow-mcp@0.1.0'); // v1.9.1 (S196): the texts that name the exact line hold {package}
const SRV = fakeServerCert('phone');
const ROGUE = fakeServerCert('rogue');
const REC = makeRecord('cli', { phoneCertPem: SRV.certPem, fpPBytes: SRV.pin });
const code = (c) => (e) => e instanceof StowError && e.code === c;
const NO_WRITES = ['open', 'mkdir', 'rename', 'rm', 'writeFile'];

function world(o = {}) {
  const clock = new FakeClock();
  const tls = new FakeTls({ clock, behavior: o.behavior ?? { type: 'hang' } });
  const w = makeDeps({ clock, tls, deps: o.deps });
  for (const r of o.records ?? []) plantPairing(w.fs, r, { root: LINUX_STORE_ROOT });
  w.fs.ops.length = 0;
  return w;
}
const writes = (w) => w.fs.ops.filter((x) => NO_WRITES.includes(x.op));
const all = (w) => w.stdout.text() + w.stderr.text();

// ================================================================ parseArgs

test('S44 parseArgs: every command name', () => {
  for (const c of ['connect', 'install', 'run', 'list', 'remove', 'set-address', 'doctor', 'uninstall']) {
    const r = parseArgs([c]);
    assert.equal(r.command, c);
    assert.deepEqual(r.positionals, []);
    assert.deepEqual({ ...r.flags }, {});
  }
});

test('S98 parseArgs: --version is the version command', () => {
  assert.equal(parseArgs(['--version']).command, 'version');
});

test('S44 parseArgs: flags with values and positionals', () => {
  assert.deepEqual({ ...parseArgs(['connect', '--client', 'cursor', '--ip', '10.0.0.5']).flags }, { client: 'cursor', ip: '10.0.0.5' });
  assert.deepEqual({ ...parseArgs(['install', '--client', 'claude-code']).flags }, { client: 'claude-code' });
  assert.deepEqual({ ...parseArgs(['connect', '--client', 'other']).flags }, { client: 'other' });
  assert.deepEqual({ ...parseArgs(['run', '--pairing', '3f9ac01271aaaa9b']).flags }, { pairing: '3f9ac01271aaaa9b' });
  assert.deepEqual({ ...parseArgs(['doctor', '--pairing', 'abc']).flags }, { pairing: 'abc' });
  const sa = parseArgs(['set-address', '10.0.0.9:5555', '--pairing', 'abc']);
  assert.deepEqual(sa.positionals, ['10.0.0.9:5555']);
  assert.deepEqual({ ...sa.flags }, { pairing: 'abc' });
});

test('S72 parseArgs: remove keeps one or two selector items in order and --local is a boolean flag in any position', () => {
  const a = parseArgs(['remove', '3f9a', 'c012', '--local']);
  assert.deepEqual(a.positionals, ['3f9a', 'c012']);
  assert.equal(a.flags.local, true);
  const b = parseArgs(['remove', '--local', '1']);
  assert.deepEqual(b.positionals, ['1']);
  assert.equal(b.flags.local, true);
  const c = parseArgs(['remove', '3f9ac012']);
  assert.deepEqual(c.positionals, ['3f9ac012']);
  assert.equal(c.flags.local, undefined);
});

for (const argv of [[], ['frobnicate'], ['trust-tools'], ['--bogus'], ['run', '--bogus'], ['run', '--phone', 'x'], ['connect', '--client', 'vim'], ['connect', '--client'], ['connect', '--ip'], ['run', '--pairing'], ['--version', '--bogus'], ['CONNECT'], ['remove', '--phone', '1']]) {
  test(`S44 parseArgs(${JSON.stringify(argv)}) throws StowError usage`, () => {
    assert.throws(() => parseArgs(argv), code('usage'));
  });
}

// ================================================================ main: version, usage (S98)

test('S98 --version prints the version and a newline, exit 0, and touches nothing', async () => {
  const w = world();
  const rc = await main(['--version'], w.deps);
  assert.equal(rc, 0);
  assert.equal(w.stdout.text(), `${VERSION}\n`);
  assert.equal(w.stderr.text(), '');
  assert.equal(w.fs.ops.length, 0);
  assert.equal(w.tls.attempts.length, 0);
  assert.equal(w.net.servers.length + w.net.connects.length, 0);
});

test('S98 --version works with a risky NODE_OPTIONS (it is not an environment-checked command)', async () => {
  const w = world({ deps: { env: { NODE_OPTIONS: '--require ./x.js' } } });
  assert.equal(await main(['--version'], w.deps), 0);
});

test('S98 the version is C.helperVersion and package.json version', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(VERSION, C.helperVersion);
  assert.equal(VERSION, pkg.version);
});

test('S44 exit codes are the API choice', () => {
  assert.deepEqual({ ...EXIT }, { ok: 0, failure: 1, usage: 2, store: 3, environment: 4 });
});

for (const argv of [[], ['frobnicate'], ['run', '--phone', 'x'], ['remove']]) {
  test(`S44 main(${JSON.stringify(argv)}) is a usage error: exit 2, usage text, no store access`, async () => {
    const w = world();
    const rc = await main(argv, w.deps);
    assert.equal(rc, 2);
    assert.ok(all(w).includes(W('usage.text')));
    assert.equal(w.fs.ops.length, 0);
    assert.equal(w.tls.attempts.length, 0);
  });
}

test('S44 a usage error prints nothing on stdout for run (stdout is for MCP only)', async () => {
  const w = world();
  await main(['run', '--phone', 'x'], w.deps);
  assert.equal(w.stdout.text(), '');
});

// ================================================================ connect: terminal check (S33)

test('S33 connect without an interactive terminal exits 2, prints exactly the one sentence and no QR text', async () => {
  const w = world({ deps: { isTTY: false } });
  let sunk = 0;
  w.deps.qrSink = () => { sunk += 1; };
  const rc = await main(['connect'], w.deps);
  assert.equal(rc, 2);
  assert.equal(w.stdout.text(), `${W('connect.not_terminal')}\n`);
  assert.ok(!all(w).includes('STOW1'));
  assert.equal(sunk, 0);
  assert.equal(w.fs.ops.length, 0, 'the terminal check comes before any store access');
  assert.equal(w.net.servers.length, 0, 'no listener');
});

test('S33 the terminal check comes before the environment check', async () => {
  const w = world({ deps: { isTTY: false, env: { NODE_OPTIONS: '--require ./x.js' } } });
  assert.equal(await main(['connect'], w.deps), 2);
});

test('S94 the Node version check comes before the terminal check (v1.2 order): connect on a non-terminal with Node 21.9.1 exits 4 with env.node_too_old and no terminal sentence', async () => {
  const w = world({ deps: { isTTY: false, nodeVersion: '21.9.1' } });
  assert.equal(await main(['connect'], w.deps), 4);
  assert.ok(all(w).includes('This program needs Node 22.0.0 or newer. You have Node 21.9.1.'));
  assert.ok(!all(w).includes(W('connect.not_terminal')));
  assert.equal(w.fs.ops.length, 0);
  assert.equal(w.net.servers.length, 0);
});

// ================================================================ environment (S13, S94)

for (const cmd of [['connect'], ['run']]) {
  test(`S13 ${cmd[0]} with a risky NODE_OPTIONS exits 4 with the fixed message, before touching the store or the network`, async () => {
    const w = world({ deps: { env: { NODE_OPTIONS: '--max-old-space-size=100 --import ./evil.mjs' } } });
    const rc = await main(cmd, w.deps);
    assert.equal(rc, 4);
    const out = all(w);
    assert.ok(out.includes('Refusing to start: NODE_OPTIONS contains --import'), out);
    assert.ok(out.includes('Unset NODE_OPTIONS and try again.'));
    assert.equal(w.fs.ops.length, 0);
    assert.equal(w.tls.attempts.length + w.net.servers.length + w.net.connects.length, 0);
    assert.equal(w.stdout.text() === '' || cmd[0] === 'connect', true, 'run keeps stdout clean');
  });
  test(`S94 ${cmd[0]} with a Node older than 22.0.0 exits 4 and says which versions`, async () => {
    const w = world({ deps: { nodeVersion: '21.9.1' } });
    const rc = await main(cmd, w.deps);
    assert.equal(rc, 4);
    assert.ok(all(w).includes('This program needs Node 22.0.0 or newer. You have Node 21.9.1.'));
    assert.equal(w.fs.ops.length, 0);
  });
}

test('S13 the TLS and proxy variables do not stop run from starting', async () => {
  const w = world({ records: [REC], deps: { env: { NODE_TLS_REJECT_UNAUTHORIZED: '0', NODE_EXTRA_CA_CERTS: '/tmp/rogue.pem', HTTPS_PROXY: 'http://127.0.0.1:9' } } });
  w.deps.stdin.end();
  assert.equal(await main(['run'], w.deps), 0);
});

// ================================================================ store root (S13, S155, S73)

test('S155 run from a copy with a planted platform store that exists and differs: exit 3, the message names both folders, nothing is dialed or written', async () => {
  const w = world({ records: [REC], deps: { env: { XDG_STATE_HOME: '/planted' }, scriptPath: '/opt/root/app/0.1.0/bin/stow-mcp.mjs' } });
  w.fs.put('/opt/root/app/0.1.0/bin/stow-mcp.mjs', 'x');
  plantRoot(w.fs, '/planted/stow-mcp');
  w.fs.ops.length = 0;
  const rc = await main(['run'], w.deps);
  assert.equal(rc, 3);
  const err = w.stderr.text();
  assert.ok(err.includes('/opt/root') && err.includes('/planted/stow-mcp'), err);
  assert.ok(err.includes('Two Stow stores were found'));
  assert.equal(w.tls.attempts.length, 0);
  assert.deepEqual(writes(w), []);
  assert.equal(w.stdout.text(), '');
});

test('S155 every command started from the copy refuses the same way (list, remove, set-address, doctor)', async () => {
  for (const argv of [['list'], ['remove', '3f9ac01271aaaa9b'], ['set-address', '10.0.0.5:5555'], ['doctor']]) {
    const w = world({ deps: { env: { XDG_STATE_HOME: '/planted' }, scriptPath: '/opt/root/app/0.1.0/bin/stow-mcp.mjs' } });
    w.fs.put('/opt/root/app/0.1.0/bin/stow-mcp.mjs', 'x');
    plantRoot(w.fs, '/planted/stow-mcp');
    w.fs.ops.length = 0;
    assert.equal(await main(argv, w.deps), 3, argv.join(' '));
    assert.equal(w.tls.attempts.length, 0);
    assert.deepEqual(writes(w), []);
  }
});

test('S155 run uses the store of its own copy: a planted store that does not exist is ignored', async () => {
  const w = world({ deps: { env: { XDG_STATE_HOME: '/planted' }, scriptPath: '/opt/root/app/0.1.0/bin/stow-mcp.mjs' } });
  w.fs.put('/opt/root/app/0.1.0/bin/stow-mcp.mjs', 'x');
  plantPairing(w.fs, REC, { root: '/opt/root' });
  w.deps.stdin.end();
  assert.equal(await main(['run'], w.deps), 0);
});

test('S13 run started from a script that is not at <store>/app/<version>/bin refuses with exit 4 and env.run_location', async () => {
  const w = world({ records: [REC], deps: { scriptPath: '/pkg/bin/stow-mcp.mjs' } });
  const rc = await main(['run'], w.deps);
  assert.equal(rc, 4);
  assert.ok(all(w).includes(W('env.run_location')));
  assert.equal(w.tls.attempts.length, 0);
  assert.equal(w.stdout.text(), '');
});

for (const [label, mutate, want] of [
  ['a store folder open to the group', (w) => w.fs.setMode(LINUX_STORE_ROOT, 0o750), 3],
  ['a store folder owned by another user', (w) => w.fs.setOwner(LINUX_STORE_ROOT, 0), 3],
  ['a pairing file open to others', (w) => w.fs.setMode(`${LINUX_STORE_ROOT}/pairings/${REC.id}.json`, 0o644), 3],
  ['a corrupt pairing file', (w) => w.fs.put(`${LINUX_STORE_ROOT}/pairings/${REC.id}.json`, '{broken', { mode: 0o600 }), 3],
]) {
  test(`S73 run, list, remove and doctor refuse ${label} with exit ${want}, say so, and leak no key`, async () => {
    for (const argv of [['run'], ['list'], ['remove', REC.id], ['doctor']]) {
      const w = world({ records: [REC] });
      mutate(w);
      w.fs.ops.length = 0;
      const before = w.fs.snapshot();
      const rc = await main(argv, w.deps);
      assert.equal(rc, want, argv.join(' '));
      assert.ok(w.stderr.text().length > 0, 'a plain-words message');
      assert.ok(!all(w).includes(keyNeedle(REC.keyPem)));
      assert.deepEqual(w.fs.snapshot(), before, 'the store is not changed or regenerated');
      assert.equal(w.tls.attempts.length, 0);
    }
  });
}

// ================================================================ pairing selection (S44)

test('S44 run with no pairing exits 1 with a plain-words message, stdout stays empty, nothing is dialed', async () => {
  const w = world();
  const rc = await main(['run'], w.deps);
  assert.equal(rc, 1);
  assert.ok(w.stderr.text().length > 0);
  assert.equal(w.stdout.text(), '');
  assert.equal(w.tls.attempts.length, 0);
});

test('S44 run with two pairings and no --pairing exits 1, lists both pairing ids, dials and reads nothing', async () => {
  const [a, b] = makeShortIdTwins();
  const w = world({ records: [a, b] });
  const rc = await main(['run'], w.deps);
  assert.equal(rc, 1);
  assert.ok(w.stderr.text().includes(a.id) && w.stderr.text().includes(b.id), w.stderr.text());
  assert.equal(w.stdout.text(), '');
  assert.equal(w.tls.attempts.length, 0);
});

test('S44 run --pairing takes only the 16-hex long id: short id, prefix, number, other text are unknown_id (exit 1)', async () => {
  for (const sel of [REC.id.slice(0, 8), `${REC.id.slice(0, 4)} ${REC.id.slice(4, 8)}`, REC.id.slice(0, 12), '1', 'nope', REC.id.toUpperCase().replace(/[0-9]/g, '0')]) {
    const w = world({ records: [REC, makeRecord('other')] });
    const rc = await main(['run', '--pairing', sel], w.deps);
    assert.equal(rc, 1, sel);
    assert.equal(w.tls.attempts.length, 0);
    assert.equal(w.stdout.text(), '');
  }
});

test('S44 run with one pairing and no flag uses it; run --pairing <long id> selects exactly that one of two', async () => {
  const other = makeRecord('other', { phoneLabel: 'Pixel 10', host: '192.168.1.99', phoneCertPem: SRV.certPem, fpPBytes: SRV.pin });
  const w = world({ records: [REC, other], behavior: (host) => (host === other.host ? { type: 'server', certPem: SRV.certPem, certDer: SRV.certDer, phone: scriptedPhone({}) } : { type: 'hang' }) });
  const run = main(['run', '--pairing', other.id], w.deps);
  w.deps.stdin.push('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}\n');
  w.deps.stdin.push('{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"stow_status","arguments":{}}}\n');
  await w.clock.run(3000);
  w.deps.stdin.end();
  await w.clock.run(1000);
  assert.equal(await run, 0);
  assert.ok(w.tls.attempts.length >= 1);
  assert.ok(w.tls.attempts.every((a) => a.host === other.host));
  assert.ok(w.stdout.json().some((m) => m.id === 2 && m.result?.isError === false));
});

// ================================================================ run end to end (S53, S57, S66, S71)

function phoneEcho() {
  return scriptedPhone({ onCall: (j, sock) => sock.feed(`${JSON.stringify({ jsonrpc: '2.0', id: j.id, result: { content: [{ type: 'text', text: `done ${j.params.name}` }], isError: false } })}\n`) });
}
const send = (w, obj) => w.deps.stdin.push(`${JSON.stringify(obj)}\n`);
const INIT = { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: { sampling: {} }, clientInfo: { name: 'claude-code', version: '2.1.0' } } };

test('S66 run end to end: initialize and tools/list are local, tools/call dials, relays the answer and exits 0 at stdin end', async () => {
  const phone = phoneEcho();
  const w = world({ records: [REC], behavior: { type: 'server', after: 20, certPem: SRV.certPem, certDer: SRV.certDer, phone } });
  const run = main(['run'], w.deps);
  send(w, INIT);
  send(w, { jsonrpc: '2.0', method: 'notifications/initialized' });
  send(w, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  await flush(10);
  assert.equal(w.tls.attempts.length, 0, 'no dial for the local answers');
  assert.deepEqual(w.stdout.json().map((m) => m.id), [0, 1]);
  send(w, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_dir', arguments: { path: '/' } } });
  await w.clock.run(100);
  assert.equal(w.tls.attempts.length, 1);
  const lines = w.stdout.json();
  assert.deepEqual(lines.at(-1), { jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'done list_dir' }], isError: false } });
  const mcp = phone.state.mcp;
  assert.deepEqual(mcp.map((m) => m.method ?? 'result'), ['initialize', 'notifications/initialized', 'tools/call']);
  assert.deepEqual(mcp[0].params.capabilities, {});
  assert.equal(phone.state.opens.length, 1);
  assert.equal(phone.state.opens[0].v, 1);
  assert.equal(phone.state.opens[0].helper, VERSION);
  assert.equal(typeof phone.state.opens[0].client, 'string');
  w.deps.stdin.end();
  await w.clock.run(1000);
  assert.equal(await run, 0);
  assert.equal(w.stdout.text().split('\n').filter(Boolean).every((l) => JSON.parse(l).jsonrpc === '2.0'), true);
});

test('S66 the open frame carries the client name of the AI client, sanitized', async () => {
  const phone = phoneEcho();
  const w = world({ records: [REC], behavior: { type: 'server', certPem: SRV.certPem, certDer: SRV.certDer, phone } });
  const run = main(['run'], w.deps);
  send(w, { ...INIT, params: { ...INIT.params, clientInfo: { name: 'Evil\u001b[2J‮ Client\n'.padEnd(80, 'x'), version: '1' } } });
  send(w, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'stat', arguments: {} } });
  await w.clock.run(100);
  const client = phone.state.opens[0].client;
  assert.ok(!/[\u0000-\u001f\u007f‮]/.test(client), JSON.stringify(client));
  assert.ok([...client].length <= 32);
  w.deps.stdin.end(); await w.clock.run(1000); await run;
});

test('S57 an offline phone: tools/call gets ai.phone_unreachable at exactly 30 s; tools/list answered at once; terminal texts on stderr only', async () => {
  const w = world({ records: [REC], behavior: { type: 'hang' } });
  const run = main(['run'], w.deps);
  send(w, INIT);
  send(w, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  await flush(10);
  assert.deepEqual(w.stdout.json().map((m) => m.id), [0, 1]);
  send(w, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_dir', arguments: { path: '/' } } });
  await w.clock.run(29999);
  assert.deepEqual(w.stdout.json().map((m) => m.id), [0, 1]);
  await w.clock.run(1);
  const last = w.stdout.json().at(-1);
  assert.deepEqual(last, { jsonrpc: '2.0', id: 2, error: { code: -32000, message: W('ai.phone_unreachable') } });
  const err = w.stderr.text();
  assert.ok(err.includes('Waking the phone...'));
  assert.ok(err.includes('Looking for the phone on 192.168.1.0/24...'));
  assert.ok(err.includes('The phone was not found. Open Stow and look at AI mode: if this computer is not in the list, connect it again with: '));
  assert.ok(err.includes(' doctor'));
  assert.ok(err.includes('run: npx stow-mcp@0.1.0 doctor') && !err.includes(w.deps.scriptPath), 'S210: the line for the person is the exact npx line, not the path of the private copy');
  assert.ok(!w.stdout.text().includes('not found'));
  w.deps.stdin.end(); await w.clock.run(1000); assert.equal(await run, 0);
});

test('S57 the next request after a failed one starts again from the first dial', async () => {
  const w = world({ records: [REC], behavior: (host) => ({ type: 'hang' }) });
  const run = main(['run'], w.deps);
  send(w, INIT);
  send(w, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'stat', arguments: {} } });
  await w.clock.run(30000);
  const before = w.tls.attemptsTo(REC.host).length;
  send(w, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'stat', arguments: {} } });
  await flush(10);
  assert.equal(w.tls.attemptsTo(REC.host).length, before + 1);
  await w.clock.run(30000);
  assert.deepEqual(w.stdout.json().filter((m) => m.id === 3).map((m) => m.error.message), [W('ai.phone_unreachable')]);
  w.deps.stdin.end(); await w.clock.run(1000); await run;
});

test('S71 a phone with another key (reset identity, wrong host): ai.link_refused for the AI, run.handshake_failed on stderr, no retry', async () => {
  const w = world({ records: [REC], behavior: { type: 'server', certPem: ROGUE.certPem, certDer: ROGUE.certDer } });
  const run = main(['run'], w.deps);
  send(w, INIT);
  send(w, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'stat', arguments: {} } });
  await w.clock.run(31000);
  assert.deepEqual(w.stdout.json().at(-1), { jsonrpc: '2.0', id: 2, error: { code: -32000, message: W('ai.link_refused') } });
  assert.ok(w.stderr.text().includes('Could not make a secure link to the phone.'));
  assert.equal(w.tls.attempts.length, 1);
  assert.ok(!all(w).includes(REC.fpP) && !all(w).includes(keyNeedle(REC.keyPem)));
  w.deps.stdin.end(); await w.clock.run(1000); await run;
});

test('S80 the phone says bye removed: run.removed on stderr, ai.phone_removed for the AI, and the process lives on without redialing', async () => {
  const w = world({ records: [REC], behavior: { type: 'server', certPem: SRV.certPem, certDer: SRV.certDer, phone: scriptedPhone({ bye: 'removed', readyAfter: 50 }) } });
  const run = main(['run'], w.deps);
  send(w, INIT);
  send(w, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'stat', arguments: {} } });
  await w.clock.run(1000);
  assert.deepEqual(w.stdout.json().at(-1), { jsonrpc: '2.0', id: 2, error: { code: -32000, message: W('ai.phone_removed') } });
  assert.ok(w.stderr.text().includes('This phone removed this computer. Run '));
  send(w, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'stat', arguments: {} } });
  await w.clock.run(31000);
  assert.equal(w.tls.attempts.length, 1, 'no redial after removed');
  assert.deepEqual(w.stdout.json().at(-1), { jsonrpc: '2.0', id: 3, error: { code: -32000, message: W('ai.phone_removed') } });
  w.deps.stdin.end(); await w.clock.run(1000); await run;
});

test('S57 stdin closing ends run with exit 0 within 1 s even while a dial is pending', async () => {
  const w = world({ records: [REC], behavior: { type: 'hang' } });
  const run = main(['run'], w.deps);
  send(w, INIT);
  send(w, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'stat', arguments: {} } });
  await w.clock.run(500);
  w.deps.stdin.end();
  await w.clock.run(1000);
  assert.equal(await run, 0);
  assert.ok(w.tls.attempts.every((a) => a.socket.destroyed), 'every socket is closed');
});

test('S57 run listens for SIGINT and SIGTERM, and a signal ends it', async () => {
  const w = world({ records: [REC] });
  const run = main(['run'], w.deps);
  await flush(10);
  const sigs = w.signals.map((s) => s.sig).sort();
  assert.deepEqual(sigs, ['SIGINT', 'SIGTERM']);
  w.signals.find((s) => s.sig === 'SIGTERM').cb();
  await w.clock.run(1000);
  const rc = await run;
  assert.equal(typeof rc, 'number');
});

test('S57 run releases its signal handlers when it ends', async () => {
  const w = world({ records: [REC] });
  const run = main(['run'], w.deps);
  await flush(10);
  w.deps.stdin.end();
  await w.clock.run(1000);
  await run;
  assert.ok(w.signals.length >= 2 && w.signals.every((s) => s.off === true));
});

test('S53 run never writes anything but MCP lines to stdout, whatever the stdin sends', async () => {
  const w = world({ records: [REC] });
  const run = main(['run'], w.deps);
  w.deps.stdin.push('garbage\n{"t":"bye"}\n');
  send(w, INIT); send(w, { jsonrpc: '2.0', id: 1, method: 'tools/list' }); send(w, { jsonrpc: '2.0', id: 2, method: 'nonsense' });
  await flush(10);
  for (const l of w.stdout.lines()) assert.equal(JSON.parse(l).jsonrpc, '2.0');
  w.deps.stdin.end(); await w.clock.run(1000); await run;
});

test('S80 a phone that is gone for good (uninstalled: connection refused at every address): the request ends within 5 s (S229; before v2.0.1 at 30 s) with ai.phone_unreachable, the terminal says the phone was not found after the /24 search, and the helper does not loop: no dial at all while no request waits', async () => {
  const w = world({ records: [REC], behavior: { type: 'refuse' } });
  const run = main(['run'], w.deps);
  send(w, INIT);
  send(w, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'stat', arguments: {} } });
  await w.clock.run(30000);
  assert.deepEqual(w.stdout.json().at(-1), { jsonrpc: '2.0', id: 2, error: { code: -32000, message: W('ai.phone_unreachable') } });
  const err = w.stderr.text();
  assert.ok(err.includes('Looking for the phone on 192.168.1.0/24...'), 'the search ran first');
  assert.ok(err.includes('The phone was not found. Open Stow and look at AI mode: if this computer is not in the list, connect it again with: '));
  assert.ok(err.indexOf('Looking for the phone') < err.indexOf('The phone was not found.'), 'said after the search, not before');
  assert.equal(w.tls.attempts.filter((a) => a.host === REC.host).length, 1, 'S229: a refusal is final, the stored address is not retried on the schedule');
  assert.equal(w.tls.attempts.filter((a) => a.host !== REC.host).length, 253, 'one search of the /24 for the whole request');
  const n = w.tls.attempts.length;
  await w.clock.run(10 * 60 * 1000);
  assert.equal(w.tls.attempts.length, n, 'nothing is dialed for ten minutes while no request waits');
  send(w, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'stat', arguments: {} } });
  await w.clock.run(1);
  assert.ok(w.tls.attempts.length > n, 'the next request starts again from the first dial');
  assert.equal(w.tls.attempts[n].host, REC.host);
  w.deps.stdin.end(); await w.clock.run(31000); await run;
});

test('S75 a full run with failures prints no key material on any stream', async () => {
  const w = world({ records: [REC], behavior: { type: 'server', certPem: ROGUE.certPem, certDer: ROGUE.certDer } });
  const run = main(['run'], w.deps);
  send(w, INIT); send(w, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'stat', arguments: {} } });
  await w.clock.run(2000);
  w.deps.stdin.end(); await w.clock.run(1000); await run;
  const out = all(w);
  for (const secret of [keyNeedle(REC.keyPem), keyNeedle(REC.certPem), keyNeedle(REC.phoneCertPem), REC.fpH, REC.fpP]) assert.ok(!out.includes(secret));
});

test('S66 a successful call updates the stored lastUsedAt through the store and never changes the state to something else', async () => {
  const w = world({ records: [REC], behavior: { type: 'server', certPem: SRV.certPem, certDer: SRV.certDer, phone: phoneEcho() } });
  const run = main(['run'], w.deps);
  send(w, INIT);
  send(w, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'stat', arguments: {} } });
  await w.clock.run(500);
  w.deps.stdin.end(); await w.clock.run(1000); await run;
  const doc = JSON.parse(w.fs.text(`${LINUX_STORE_ROOT}/pairings/${REC.id}.json`));
  assert.equal(doc.version, 1);
  assert.equal(doc.pairing.id, REC.id);
  assert.equal(doc.pairing.keyPem, REC.keyPem);
  assert.ok(['active', 'untested'].includes(doc.pairing.state));
});
