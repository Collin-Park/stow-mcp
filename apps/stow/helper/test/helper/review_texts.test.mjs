// Group "helper": checker v1.5, what the owner is told (spec S184, S185, S186, S187). Written from review findings
// helper-product F2 (uninstall), F3 (set-address), F4 (install), F6 (reason tokens), F7 (doctor), F11 (remove) and the decisions
// "set-address accepts only RFC 1918 unicast hosts" and "uninstall and a declined config say exactly what is left to do".
// The words are the implementer's; the tests pin FACTS (a path, a command, an id, a number), never a wording.
import test from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../../src/cli.mjs';
import { FakeClock } from './support/clock.mjs';
import { FakeTls, fakeServerCert, scriptedPhone } from './support/sockets.mjs';
import { makeDeps, plantPairing, plantTombstone, LINUX_STORE_ROOT, COPY_SCRIPT } from './support/misc.mjs';
import { makeRecord, shortIdOf } from './support/util.mjs';

const ROOT = LINUX_STORE_ROOT;
const SRV = fakeServerCert('phone');
const REC = makeRecord('review', { phoneCertPem: SRV.certPem, fpPBytes: SRV.pin, phoneLabel: 'Galaxy S22' });
const CURSOR = '/home/u/.cursor/mcp.json';

function world(o = {}) {
  const clock = new FakeClock();
  const w = makeDeps({ clock, deps: o.deps });
  const tls = new FakeTls({ clock, behavior: o.behavior ?? { type: 'refuse' } });
  w.deps.tls = tls; w.tls = tls;
  for (const r of o.records ?? []) plantPairing(w.fs, r, { root: ROOT });
  if (o.stdin !== undefined) { w.deps.stdin.push(o.stdin); w.deps.stdin.end(); }
  w.fs.ops.length = 0;
  return w;
}
const out = (w) => w.stdout.text() + w.stderr.text();
/** What was printed after the last question mark prompt `> ` of a question: the owner's answer has been given by then. */
const afterAnswer = (w) => { const t = out(w); return t.slice(t.lastIndexOf('\n> ') + 3); };
const cursorConfig = () => `${JSON.stringify({ mcpServers: { stow: { type: 'stdio', command: '/usr/local/bin/node', args: [`${ROOT}/app/0.1.0/bin/stow-mcp.mjs`, 'run', '--pairing', REC.id] } } }, null, 2)}\n`;

// ---------------------------------------------------------------- S185 uninstall says what is left (F2)
test('S185 uninstall, config question answered n: the text after the answer names the config file that still points at Stow', async () => {
  const w = world({ records: [REC], stdin: 'n\n' });
  w.fs.put(CURSOR, cursorConfig(), { mode: 0o600 });
  assert.equal(await main(['uninstall'], w.deps), 0);
  assert.ok(afterAnswer(w).includes(CURSOR), `left to do is not named:\n${afterAnswer(w)}`);
});

test('S185 uninstall, a registered Claude Code server and n: the text after the answer gives the exact remove command', async () => {
  const w = world({ records: [REC], stdin: 'n\n', deps: { env: { PATH: '/usr/local/bin' } } });
  w.fs.put('/usr/local/bin/claude', '#!/bin/sh\n', { mode: 0o755, dirMode: 0o755 });
  w.spawn.results.push({ code: 0, stdout: '', stderr: '' }); // claude mcp get stow
  assert.equal(await main(['uninstall'], w.deps), 0);
  assert.ok(afterAnswer(w).includes('claude mcp remove stow --scope user'), `left to do is not named:\n${afterAnswer(w)}`);
});

test('S185 uninstall tells the owner that the phone still lists the computer (Stow > Computers), as remove does', async () => {
  const w = world({ records: [REC] });
  assert.equal(await main(['uninstall'], w.deps), 0);
  assert.ok(out(w).includes('Stow > Computers'), out(w));
});

test('S185 uninstall with y on a Cursor config that is rewritten names the backup file that is left behind', async () => {
  const w = world({ records: [REC], stdin: 'y\n' });
  w.fs.put(CURSOR, cursorConfig(), { mode: 0o600 });
  assert.equal(await main(['uninstall'], w.deps), 0);
  if (w.fs.exists(`${CURSOR}.bak`)) assert.ok(afterAnswer(w).includes('mcp.json.bak'), `a .bak copy is left and not mentioned:\n${afterAnswer(w)}`);
});

// ---------------------------------------------------------------- S185 install prints the command to use (F4)
test('S185 install prints the absolute node path and the private script path, the command that `run` and the AI client config use', async () => {
  const w = makeDeps({ deps: { scriptPath: '/pkg/bin/stow-mcp.mjs' } });
  for (const [p, c] of Object.entries({
    '/pkg/package.json': JSON.stringify({ name: 'stow-mcp', version: '0.1.0', files: ['bin', 'src', 'install-lines.json'] }),
    '/pkg/bin/stow-mcp.mjs': '//\n', '/pkg/src/cli.mjs': '//\n', '/pkg/install-lines.json': '{}',
  })) w.fs.put(p, c, { mode: 0o644, dirMode: 0o755 });
  assert.equal(await main(['install'], w.deps), 0);
  assert.ok(out(w).includes(`${ROOT}/app/0.1.0/bin/stow-mcp.mjs`), `install prints no private command:\n${out(w)}`);
  assert.ok(out(w).includes(w.deps.execPath));
});

// ---------------------------------------------------------------- S186 reasons in words (F6)
const REASON_TOKEN = /\((not_local|public|choice|format|own|subnet|port|loopback|private)\)/;
for (const ip of ['abc', '127.0.0.1', '8.8.8.8', '10.0.0.1', '300.1.1.1']) {
  test(`S186 connect --ip ${ip}: the refusal has no internal reason token in brackets`, async () => {
    const w = makeDeps();
    w.net.interfaces = { eth0: [{ address: '192.168.1.5', family: 'IPv4', internal: false, netmask: '255.255.255.0', cidr: '192.168.1.5/24', mac: '00:00:00:00:00:00' }] };
    w.net.route = '192.168.1.5';
    w.deps.stdin.end();
    const rc = await main(['connect', '--ip', ip], w.deps);
    assert.notEqual(rc, 0);
    assert.ok(!REASON_TOKEN.test(out(w)), out(w));
  });
}

test('S186 connect --ip 10.0.0.1 (not an address of this computer) says which address it did find', async () => {
  const w = makeDeps();
  w.net.interfaces = { eth0: [{ address: '192.168.1.5', family: 'IPv4', internal: false, netmask: '255.255.255.0', cidr: '192.168.1.5/24', mac: '00:00:00:00:00:00' }] };
  w.net.route = '192.168.1.5';
  w.deps.stdin.end();
  await main(['connect', '--ip', '10.0.0.1'], w.deps);
  assert.ok(out(w).includes('192.168.1.5'), out(w));
});

for (const [bad, number] of [['192.168.1.9:80', '1024'], ['192.168.1.9:65536', '65535']]) {
  test(`S186 set-address ${bad}: the refusal names the allowed port range (${number}), not only the form of the address`, async () => {
    const w = world({ records: [REC] });
    assert.notEqual(await main(['set-address', bad], w.deps), 0);
    assert.ok(out(w).includes(number), out(w));
  });
}

// ---------------------------------------------------------------- S184 set-address takes private unicast hosts only (F3)
for (const bad of ['8.8.8.8:50000', '169.254.1.1:50000', '0.0.0.0:50000', '127.0.0.1:50000', '100.64.0.1:50000', '172.32.0.1:50000', '172.15.255.1:50000', '11.0.0.1:50000', '192.169.0.1:50000', '224.0.0.1:50000', '255.255.255.255:50000']) {
  test(`S184 set-address ${bad} is refused and changes nothing`, async () => {
    const w = world({ records: [REC] });
    const before = w.fs.snapshot();
    const rc = await main(['set-address', bad], w.deps);
    assert.notEqual(rc, 0);
    assert.deepEqual(w.fs.snapshot(), before);
    assert.ok(!out(w).includes('Saved the new phone address'));
  });
}
for (const good of ['10.1.2.3:50000', '172.16.0.9:50000', '172.31.255.9:50000', '192.168.1.9:50000']) {
  test(`S184 set-address ${good} is saved`, async () => {
    const w = world({ records: [REC] });
    assert.equal(await main(['set-address', good], w.deps), 0);
    assert.equal(JSON.parse(w.fs.text(`${ROOT}/pairings/${REC.id}.json`)).pairing.host, good.split(':')[0]);
  });
}

// ---------------------------------------------------------------- S187 doctor tells what to do (F7)
test('S187 doctor, phone not found: the text names set-address and does not send the owner back to doctor', async () => {
  const w = world({ records: [REC], behavior: { type: 'hang' } });
  main(['doctor'], w.deps);
  await w.clock.run(61000);
  const t = out(w);
  assert.ok(t.includes('set-address'), t);
  assert.ok(!/then run:[^\n]*doctor/.test(t), 'doctor must not tell the owner to run doctor');
});

test('S187 doctor, phone answers TLS but waits for a tap: the advice is to tap Allow on the phone, not to check Wi-Fi', async () => {
  const w = world({ records: [REC], behavior: { type: 'server', certPem: SRV.certPem, certDer: SRV.certDer, phone: scriptedPhone({ neverReady: true }) } });
  main(['doctor'], w.deps);
  await w.clock.run(61000);
  const t = out(w);
  assert.ok(/\b(tap|allow)\b/i.test(t.replace('Waiting for approval on the phone...', '')), t);
  assert.ok(!t.includes('guest Wi-Fi'), 'the link is up: the Wi-Fi causes are wrong advice');
});

// ---------------------------------------------------------------- S185 remove names the phone (F11)
test('S185 remove <id> says which phone it removed: the label and the short id', async () => {
  const w = world({ records: [REC] });
  assert.equal(await main(['remove', REC.id, '--local'], w.deps), 0);
  assert.ok(out(w).includes('Galaxy S22'), out(w));
  assert.ok(out(w).includes(shortIdOf(Buffer.from(REC.fpH, 'base64url'))), out(w));
});
