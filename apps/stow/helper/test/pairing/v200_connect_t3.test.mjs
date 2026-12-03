// Group "pairing": lane T3 rounds C1, C3, C4, C5 on `runConnect` over REAL loopback sockets and TLS (spec-link S210, S212, S213, S214).
// The phone is the independent double of support/phone.mjs; the clock is fake; the store is a real temporary folder. The faults are made by
// wrapping the fs and the net of the environment, never by editing the helper.
//
// Why it works: each test reads what a person really sees (every byte of stdout and stderr) and what is really left on the disk, with the
// decided sentences typed here as literals. The WSL and ssh cases use a computer whose only interface is a NON-internal 127.0.0.1 named eth0, so
// the helper really binds it when the person says yes (a real listener, a real QR) and the text before it is the only difference.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runConnect } from '../../src/connect.mjs';
import { selectPairingAddress } from '../../src/netinfo.mjs';
import { makeEnv, RealPhone, parsePayload } from './support/connect_env.mjs';

// win32 paths are never made here (the file would create folders with backslashes in the working folder)
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'stow-t3-'));
const here = process.cwd();
process.chdir(scratch);
test.after(() => { process.chdir(here); fs.rmSync(scratch, { recursive: true, force: true }); });

const LO = (name = 'eth0', internal = false) => ({ [name]: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal, cidr: '127.0.0.1/8', mac: '00:00:00:00:00:00' }] });
const WSL_TEXT = 'This computer runs inside WSL, so the address found here belongs to a virtual network that your phone cannot reach. When you start connect again, add --ip and the Wi-Fi address of Windows (this needs mirrored networking in WSL), or start it in a terminal window on the computer itself, outside WSL.';
const SSH_TEXT = 'You are connected to this computer over ssh, so the address found here may not be on the Wi-Fi of your phone. When you start connect again, add --ip and an address that your phone can reach, or start it in a terminal window on the computer itself.';
const ASK_ONE = 'Only this address was found. Type its number to use it anyway:\n1) 127.0.0.1 (eth0)';
const count = (text, part) => text.split(part).length - 1;

const errorWith = (code, p, syscall = 'open') => Object.assign(new Error(`${code}: ${syscall} '${p}'`), { code, path: p, syscall });
/** Wraps an fs object so that `rule(op, firstArg)` can answer with an error (thrown) or a text (returned by readFile). */
function wrapFs(inner, rule) {
  return new Proxy(inner, {
    get(target, key) {
      const value = target[key];
      if (typeof value !== 'function') return value;
      return async (...args) => {
        const hit = typeof args[0] === 'string' ? rule(String(key), args[0]) : undefined;
        if (hit instanceof Error) throw hit;
        if (typeof hit === 'string') return hit;
        return value.apply(target, args);
      };
    },
  });
}
const endConnect = async (env, p) => { env.sigint(); await Promise.race([p, new Promise((r) => setTimeout(r, 3000))]); };

/** The pairing up to and including the link test; returns the connect promise. `startListener` false = the phone does not answer the link test. */
async function pair(env, { client, listener = true, answers = [] }) {
  const p = runConnect(env.deps, { client }).catch((e) => ({ threw: e }));
  const payload = await Promise.race([env.qrSeen, p.then((r) => { throw new Error(`runConnect ended before the QR: ${JSON.stringify(r)}\n${env.all()}`); })]);
  const parsed = parsePayload(payload);
  const phone = new RealPhone(env, `t3-${client}`);
  phone.scan(payload);
  assert.equal(await phone.dial(parsed.ip, parsed.port), true);
  await phone.hello(); await phone.reveal(); await phone.proof();
  await env.until(() => env.text().includes('Type the 6 digits shown on THAT phone'), 'the phone prompt');
  env.stdin.push(`${phone.sp.code}\n`);
  phone.allow();
  const confirm = await phone.next();
  const done = phone.sp.onConfirm(confirm);
  if (listener) await phone.startSessionListener();
  phone.send(done);
  for (const [question, answer] of answers) {
    await env.until(() => question.test(env.text()), `the question ${question}`);
    env.stdin.push(answer);
  }
  const code = await Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`runConnect did not finish\n${env.all().slice(-900)}`)), 15000))]);
  await phone.stop();
  return { code, phone, parsed };
}

// ================================================================ C4: WSL and ssh (G08)

test('S213 selectPairingAddress: with `via` the one routed address of a real interface is NOT taken silently: kind ask with the note; --ip, no candidate and no via are as before', () => {
  const interfaces = { eth0: [{ address: '192.168.1.5', netmask: '255.255.255.0', family: 'IPv4', internal: false, cidr: '192.168.1.5/24', mac: '00:00:00:00:00:00' }] };
  const base = { interfaces, routeIp: '192.168.1.5' };
  assert.deepEqual(selectPairingAddress(base), { kind: 'one', address: '192.168.1.5', iface: 'eth0' }, 'no via: as before');
  for (const via of ['wsl', 'ssh']) {
    assert.deepEqual(selectPairingAddress({ ...base, via }), { kind: 'ask', candidates: [{ n: 1, address: '192.168.1.5', iface: 'eth0' }], note: via }, via);
    assert.deepEqual(selectPairingAddress({ ...base, via, ip: '192.168.1.5' }), { kind: 'one', address: '192.168.1.5', iface: 'eth0' }, `${via} with --ip: the person decided`);
    assert.deepEqual(selectPairingAddress({ interfaces: {}, routeIp: null, via }), { kind: 'refused', reason: 'none' }, `${via} with no address`);
  }
});

test('S213 selectPairingAddress: several candidates keep their question and gain the note too', () => {
  const iface = (address) => ({ address, netmask: '255.255.255.0', family: 'IPv4', internal: false, cidr: `${address}/24`, mac: '00:00:00:00:00:00' });
  const got = selectPairingAddress({ interfaces: { eth0: [iface('192.168.1.5')], eth1: [iface('10.0.0.7')] }, routeIp: '192.168.1.5', via: 'ssh' });
  assert.equal(got.kind, 'ask');
  assert.equal(got.note, 'ssh');
  assert.equal(got.candidates.length, 2);
});

const SITUATIONS = [
  { label: 'WSL_DISTRO_NAME is set', env: { WSL_DISTRO_NAME: 'Ubuntu' }, text: WSL_TEXT },
  { label: '/proc/version says microsoft (WSL2 kernel)', proc: 'Linux version 5.15.153.1-microsoft-standard-WSL2 (root@1234) (gcc) #1 SMP', text: WSL_TEXT },
  { label: '/proc/version says Microsoft (WSL1, capital letter)', proc: 'Linux version 4.4.0-19041-Microsoft (Microsoft@Microsoft.com) (gcc version 5.4.0)', text: WSL_TEXT },
  { label: 'SSH_CONNECTION is set', env: { SSH_CONNECTION: '203.0.113.9 51234 192.168.1.5 22' }, text: SSH_TEXT },
  { label: 'WSL and ssh together: the WSL text only', env: { WSL_DISTRO_NAME: 'Debian', SSH_CONNECTION: '203.0.113.9 51234 192.168.1.5 22' }, text: WSL_TEXT },
];
for (const s of SITUATIONS) {
  test(`S213 connect when ${s.label}: the fixed text, then the question with that one address; the QR comes only after the person types 1`, { timeout: 60000 }, async () => {
    const env = makeEnv(`s213-${s.label}`, { interfaces: LO('eth0', false), routeIp: '127.0.0.1', env: s.env });
    if (s.proc !== undefined) env.deps.fs = wrapFs(env.deps.fs, (op, p) => (op === 'readFile' && p === '/proc/version' ? s.proc : undefined));
    const p = runConnect(env.deps, { client: 'other' }).catch((e) => ({ threw: e }));
    try {
      await env.until(() => env.text().includes('> '), 'the question');
      assert.equal(env.text(), `${s.text}\n${ASK_ONE}\n> `, 'the text, the one address, nothing else; no code yet');
      assert.equal(env.captured.listens.length, 0, 'nothing listens before the person answered');
      env.stdin.push('1\n');
      await env.until(() => env.text().includes('Phone cannot connect? Press P.'), 'the code after the answer');
      assert.ok(env.text().includes('Using Wi-Fi 127.0.0.1 port '));
      assert.equal(count(env.text(), s.text), 1, 'the text is printed once');
    } finally {
      await endConnect(env, p);
      env.cleanup();
    }
  });
}

test('S213 --ip: the person decided, so there is no text and no question, in WSL and over ssh', { timeout: 60000 }, async () => {
  for (const e of [{ WSL_DISTRO_NAME: 'Ubuntu' }, { SSH_CONNECTION: '203.0.113.9 51234 192.168.1.5 22' }]) {
    const env = makeEnv('s213-ip', { interfaces: LO('eth0', false), routeIp: '127.0.0.1', env: e });
    const p = runConnect(env.deps, { client: 'other', ip: '127.0.0.1' }).catch((x) => ({ threw: x }));
    try {
      await env.until(() => env.text().includes('Phone cannot connect? Press P.'), 'the code');
      assert.ok(!env.text().includes(WSL_TEXT) && !env.text().includes(SSH_TEXT) && !env.text().includes('Only this address was found'), env.text());
    } finally {
      await endConnect(env, p);
      env.cleanup();
    }
  }
});

test('S213 an empty SSH_CONNECTION, no WSL and a normal /proc/version: no text and no question (the code comes at once)', { timeout: 60000 }, async () => {
  const env = makeEnv('s213-plain', { interfaces: LO('eth0', false), routeIp: '127.0.0.1', env: { SSH_CONNECTION: '' } });
  env.deps.fs = wrapFs(env.deps.fs, (op, p) => (op === 'readFile' && p === '/proc/version' ? 'Linux version 6.8.0-45-generic (buildd@lcy02) (gcc 13.2.0)' : undefined));
  const p = runConnect(env.deps, { client: 'other' }).catch((e) => ({ threw: e }));
  try {
    await env.until(() => env.text().includes('Phone cannot connect? Press P.'), 'the code');
    assert.ok(!env.text().includes('Only this address was found'));
  } finally {
    await endConnect(env, p);
    env.cleanup();
  }
});

test('S213 on macOS the helper never reads /proc/version, but ssh still counts', { timeout: 60000 }, async () => {
  const env = makeEnv('s213-darwin', { platform: 'darwin', interfaces: LO('en0', false), routeIp: '127.0.0.1', env: { SSH_CONNECTION: '203.0.113.9 51234 192.168.1.5 22' } });
  const reads = [];
  env.deps.fs = wrapFs(env.deps.fs, (op, p) => { if (p === '/proc/version') reads.push(op); return undefined; });
  const p = runConnect(env.deps, { client: 'other' }).catch((e) => ({ threw: e }));
  try {
    await env.until(() => env.text().includes('> '), 'the question');
    assert.ok(env.text().startsWith(`${SSH_TEXT}\n`), env.text());
    assert.deepEqual(reads, [], 'no read of /proc/version on macOS');
  } finally {
    await endConnect(env, p);
    env.cleanup();
  }
});

// ================================================================ C5: EACCES on the pairing port (G20)

test('S214 the pairing port refused with EACCES (a Windows excluded port range): connect falls back to a free port like EADDRINUSE, tells the port, draws a working code, and prints no stack', { timeout: 60000 }, async () => {
  for (const code of ['EACCES', 'EADDRINUSE']) {
    const refusing = {
      createServer: (...a) => {
        const server = net.createServer(...a);
        const listen = server.listen.bind(server);
        server.listen = (o, ...rest) => {
          if (o !== null && typeof o === 'object' && o.port === 49517) { process.nextTick(() => server.emit('error', errorWith(code, '127.0.0.1:49517', 'listen'))); return server; }
          return listen(o, ...rest);
        };
        return server;
      },
      connect: net.connect,
      networkInterfaces: () => LO('lo', true),
      routeAddress: async () => '127.0.0.1',
    };
    const env = makeEnv(`s214-${code}`, { net: refusing });
    const p = runConnect(env.deps, { client: 'other' }).catch((e) => ({ threw: e }));
    try {
      const payload = await Promise.race([env.qrSeen, p.then((r) => { throw new Error(`ended before the code: ${JSON.stringify(r)}\n${env.all()}`); })]);
      const { port } = parsePayload(payload);
      assert.notEqual(port, 49517, code);
      assert.ok(port > 0 && port < 65536);
      assert.ok(env.text().includes(`Using Wi-Fi 127.0.0.1 port ${port}`), `${code}: the line names the port that is really used\n${env.text()}`);
      assert.ok(!/EACCES|EADDRINUSE|\n\s+at /.test(env.all()), `${code}: no raw error text\n${env.all()}`);
      assert.equal(await new Promise((res) => { const s = net.connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); res(true); }); s.once('error', () => res(false)); }), true, `${code}: something listens on that port`);
    } finally {
      await endConnect(env, p);
      env.cleanup();
    }
  }
});

// ================================================================ C5: a failed private copy and a failed config write (G21)

const COPY_FAILED = (reason, line = 'npx stow-mcp@3.4.5 install') => `Paired, but the helper could not copy itself to its own folder: ${reason}. Your AI program cannot start Stow until it can. Fix that, then run exactly this line in your own terminal window: ${line}`;
const THREE_FOUR_FIVE = (env) => { env.deps.installLines = { ...env.deps.installLines, version: '3.4.5', lines: ['cd ~', 'npx stow-mcp@3.4.5 connect'] }; };

for (const [code, words] of [['ENOSPC', 'the disk is full'], ['EROFS', 'the disk is read-only'], ['EACCES', 'permission denied']]) {
  test(`S214 the private copy fails with ${code}: one fixed sentence with the reason and the install line, no AI-client question, no restart line, exit 1, the pairing is kept`, { timeout: 60000 }, async () => {
    const env = makeEnv(`s214-copy-${code}`);
    THREE_FOUR_FIVE(env);
    const inApp = /[\\/]app([\\/]|$)/;
    let failedAt = null;
    env.deps.fs = wrapFs(env.deps.fs, (op, p) => { if (['mkdir', 'open', 'writeFile', 'rename', 'copyFile'].includes(op) && inApp.test(p)) { failedAt ??= p; return errorWith(code, failedAt, op); } return undefined; });
    const spawned = [];
    env.deps.spawn = async (file, args) => { spawned.push([file, args]); return { code: 127, stdout: '', stderr: '' }; };
    try {
      const { code: rc } = await pair(env, { client: 'cursor' });
      assert.equal(rc, 1, 'the set-up is not complete: not exit 0');
      assert.notEqual(failedAt, null, 'the copy was tried');
      assert.equal(count(env.all(), COPY_FAILED(`${words} for ${failedAt}`)), 1, `the one sentence, once\n${env.all()}`);
      assert.ok(!env.all().includes('Write this?'), 'no config entry that cannot work is offered');
      assert.ok(!env.all().includes('Restart your AI client'), 'the restart line is not printed');
      assert.ok(!env.all().includes('Add this MCP server'), 'no setup line either');
      assert.deepEqual(spawned, [], 'no `claude mcp add`');
      assert.equal(env.pairingFiles().length, 1, 'the pairing is stored and works');
      assert.ok(env.text().includes('Paired with Test Phone. The link works.'));
      assert.equal(fs.existsSync(path.join(env.dir, '.cursor')), false, 'no Cursor config is made');
    } finally {
      env.cleanup();
    }
  });
}

test('S214 the config write of Cursor fails after the y: the person sees "Could not write it" and the block to paste, the exit code is 1, nothing half-written is left', { timeout: 60000 }, async () => {
  const env = makeEnv('s214-config');
  env.deps.fs = wrapFs(env.deps.fs, (op, p) => (['open', 'rename', 'mkdir', 'writeFile'].includes(op) && p.includes(`${path.sep}.cursor`) ? errorWith('EACCES', p, op) : undefined));
  try {
    const { code } = await pair(env, { client: 'cursor', answers: [[/Write this\? \[y\/N\]/, 'y\n']] });
    assert.equal(code, 1);
    const shown = env.text();
    assert.ok(shown.includes('Could not write it. Add the server yourself with the line above.'), shown);
    assert.ok(/Add this MCP server to your AI client:\n\{\n  "mcpServers": \{\n    "stow": \{\n      "type": "stdio"/.test(shown), `the JSON to paste is shown after the failure\n${shown}`);
    assert.ok(!shown.includes('Written. Restart your AI client'), shown);
    assert.ok(!shown.includes('Restart your AI client, then ask'), 'the restart line is for a finished set-up only');
    assert.ok(!/\n\s+at /.test(env.all()), 'no stack');
  } finally {
    env.cleanup();
  }
});

// ================================================================ C1: the line after "Paired, not tested"

test('S210 a link test that fails: "Paired, not tested. Run npx stow-mcp@<own version> doctor after fixing the causes below." (the own version of the install lines, no path)', { timeout: 60000 }, async () => {
  const env = makeEnv('s210-untested');
  THREE_FOUR_FIVE(env);
  try {
    const { code } = await pair(env, { client: 'other', listener: false });
    assert.equal(code, 1);
    assert.ok(env.text().includes('Paired, not tested. Run npx stow-mcp@3.4.5 doctor after fixing the causes below.'), env.text());
    assert.ok(!/Run "[^\n]*doctor after/.test(env.text()));
  } finally {
    env.cleanup();
  }
});

// ================================================================ C3: connect prints the block of a program that it does not write for

test('S212 connect --client codex: after the link works it prints the TOML block, the file in the home folder and the restart words, writes nothing, then the restart line; exit 0', { timeout: 60000 }, async () => {
  const env = makeEnv('s212-codex');
  env.deps.execPath = path.join(env.dir, 'tools', 'node'); // not a real file: the path of process.execPath stays as it is
  const spawned = [];
  env.deps.spawn = async (file, args) => { spawned.push([file, args]); return { code: 127, stdout: '', stderr: '' }; };
  try {
    const { code } = await pair(env, { client: 'codex' });
    assert.equal(code, 0);
    const bin = path.join(env.storeDir, 'app', '0.1.0', 'bin', 'stow-mcp.mjs');
    const id = env.pairingFiles()[0].replace(/\.json$/, '');
    const toml = (s) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    const block = `[mcp_servers.stow]\ncommand = ${toml(env.deps.execPath)}\nargs = [${[bin, 'run', '--pairing', id].map(toml).join(', ')}]`;
    const want = `Nothing was written. To add Stow to Codex, put this block in the file ${path.join(env.dir, '.codex', 'config.toml')}:\n${block}\nThen quit Codex completely and start it again.\n`;
    assert.ok(env.text().includes(want), env.text());
    assert.ok(env.text().endsWith('Restart your AI client, then ask: what is on my phone?\n'), 'the restart line comes last');
    assert.equal(fs.existsSync(path.join(env.dir, '.codex')), false, 'the file of Codex is not touched');
    assert.deepEqual(spawned, []);
  } finally {
    env.cleanup();
  }
});

test('S212 connect with no --client and no program found asks the question with all eight programs; the answer 4 (VS Code) gives its block', { timeout: 60000 }, async () => {
  const env = makeEnv('s212-ask');
  env.deps.execPath = path.join(env.dir, 'tools', 'node');
  try {
    const { code } = await pair(env, { client: undefined, answers: [[/Type the number:/, '4\n']] });
    assert.equal(code, 0);
    assert.ok(env.text().includes('Which AI client do you use? Type the number:\n1) Claude Code\n2) Cursor\n3) Claude Desktop\n4) VS Code\n5) Windsurf\n6) Codex\n7) Zed\n8) Another program\n'), env.text());
    assert.ok(env.text().includes(`To add Stow to VS Code, put this block in the file ${path.join(env.dir, '.config', 'Code', 'User', 'mcp.json')}:\n{\n  "servers": {\n    "stow": {\n      "type": "stdio",`), env.text());
  } finally {
    env.cleanup();
  }
});
