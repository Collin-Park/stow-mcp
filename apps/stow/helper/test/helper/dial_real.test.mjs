// Group "helper": the REAL pinned dial over loopback TLS with real certificates (S7, S13, S50, S117 mapping of real errors).
// Needs the `openssl` command to make test certificates at run time (no key is stored in the repository).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import tls from 'node:tls';
import net from 'node:net';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, X509Certificate } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { pinnedDial, openLink, DialError } from '../../src/dial.mjs';
import { FakeClock } from './support/clock.mjs';
import { flush } from './support/util.mjs';

const run = promisify(execFile);
const CHILD = fileURLToPath(new URL('./fixtures/dial_child.mjs', import.meta.url));
let tmp; let helper; let phone; let rogue;
const servers = [];

async function makeCert(name) {
  const key = path.join(tmp, `${name}.key`); const crt = path.join(tmp, `${name}.crt`);
  await run('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-subj', `/CN=${name}-${Math.random().toString(16).slice(2, 10)}`, '-days', '3', '-keyout', key, '-out', crt, '-addext', 'extendedKeyUsage=serverAuth,clientAuth']);
  const certPem = await fsp.readFile(crt, 'utf8'); const keyPem = await fsp.readFile(key, 'utf8');
  return { name, key, crt, certPem, keyPem, der: new X509Certificate(certPem).raw, pin: createHash('sha256').update(new X509Certificate(certPem).raw).digest() };
}
// S203: on Node 22.0.0 the test runner does not wait for an async top-level `before` hook, so the certificates are made with a top-level await
// (found 2026-12-01 when the suite was run on 22.0.0, the new floor: a problem of the test tool, not of the helper; the helper dial passed).
tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'stow-dial-real-'));
[helper, phone, rogue] = await Promise.all([makeCert('helper'), makeCert('phone'), makeCert('rogue')]);
after(async () => {
  for (const s of servers) s.close();
  await fsp.rm(tmp, { recursive: true, force: true });
});

/** A TLS 1.3 server like the phone listener: requests (does not require) a client certificate; records what it sees. */
function listen(cert, onConn) {
  const seen = { connections: [], bytes: 0, tlsErrors: 0, clientCerts: [] };
  const server = tls.createServer({ cert: cert.certPem, key: cert.keyPem, requestCert: true, rejectUnauthorized: false, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ALPNProtocols: ['stow/1'] }, (sock) => {
    const pc = sock.getPeerCertificate(true);
    seen.clientCerts.push(Buffer.isBuffer(pc?.raw) ? createHash('sha256').update(pc.raw).digest('hex') : null);
    seen.connections.push({ protocol: sock.getProtocol(), alpn: sock.alpnProtocol });
    sock.on('data', (d) => { seen.bytes += d.length; });
    sock.on('error', () => {});
    onConn?.(sock, seen);
  });
  server.on('tlsClientError', () => { seen.tlsErrors += 1; });
  servers.push(server);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, seen })));
}

const deps = () => ({ tls, clock: new FakeClock(), env: process.env });
/** Real sockets: poll (real time, safety limit 5 s) until the server side has seen what the client side already did. */
async function until(cond, what) {
  for (let i = 0; i < 250; i++) { if (cond()) return; await new Promise((r) => setTimeout(r, 20)); }
  assert.fail(`timed out waiting for ${what}`);
}
const o = (port, over = {}) => ({ host: '127.0.0.1', port, certPem: helper.certPem, keyPem: helper.keyPem, phoneCertPem: phone.certPem, pin: phone.pin, ...over });

/**
 * S2: the key exchange of this connection is ephemeral and fresh. The socket needs `getProtocol`, `getEphemeralKeyInfo`, `isSessionReused` and `getCipher`.
 * What each Node reports for the same TLS 1.3 handshake depends on its OpenSSL (the group is not pinned; a hybrid group is stronger than X25519):
 *  - Node 22 (OpenSSL 3.0): `{ type: 'ECDH', name: 'X25519', size: 253 }` (P-256 reports 256);
 *  - Node 24 (OpenSSL 3.5): the hybrid X25519MLKEM768 is the default and `getEphemeralKeyInfo()` returns an object with no `type` and no `size` (`JSON.stringify` shows `{}`);
 *  - Node 26: `{ type: 'TLSGroup', name: 'X25519MLKEM768' }`.
 * TLS 1.3 has no static key exchange at all, so for the empty answer and the TLSGroup the protocol, a TLS 1.3 cipher suite and "not resumed"
 * (a full handshake, no PSK from a ticket) are what proves the ephemeral exchange.
 * @param {{ getProtocol(): string | null, getEphemeralKeyInfo(): any, isSessionReused(): boolean, getCipher(): { name: string } | null }} sock
 */
export function assertEphemeralKeyExchange(sock) {
  const proto = sock.getProtocol();
  assert.equal(proto, 'TLSv1.3', `the protocol is not TLSv1.3: ${proto}`);
  assert.equal(sock.isSessionReused(), false, 'the handshake was resumed from a ticket: not a fresh ephemeral exchange');
  const eph = sock.getEphemeralKeyInfo();
  const cipher = sock.getCipher()?.name ?? '';
  assert.match(cipher, /^TLS_/, `not a TLS 1.3 cipher suite: ${cipher}`);
  if (eph && eph.type === 'ECDH') {
    assert.ok(eph.size >= 253, `the ephemeral key is too small (X25519 reports 253, P-256 256): ${JSON.stringify(eph)}`);
  } else if (eph && eph.type === 'TLSGroup') {
    assert.equal(typeof eph.name, 'string', `a TLSGroup with no name: ${JSON.stringify(eph)}`);
    assert.ok(eph.name.length > 0, `a TLSGroup with no name: ${JSON.stringify(eph)}`);
  } else {
    // the empty answer of a hybrid group: an object whose `type` and `size` are both unset (Node 24 returns { type: undefined, name: undefined, size: undefined })
    assert.ok(eph !== null && typeof eph === 'object' && eph.type === undefined && eph.size === undefined, `the TLS key exchange is neither ECDH nor a named group nor the empty answer of a hybrid group: ${JSON.stringify(eph)}`);
  }
}

test('S50 real TLS: a right-pin dial connects with TLSv1.3 and ALPN stow/1, and the server sees the helper certificate', async () => {
  const s = await listen(phone);
  const sock = await pinnedDial(deps(), o(s.port));
  try {
    assert.equal(sock.getProtocol(), 'TLSv1.3');
    assert.equal(sock.alpnProtocol, 'stow/1');
    // S2: the key exchange is ephemeral. `getEphemeralKeyInfo()` is available on a CLIENT socket (not on a server-side one, api F3), so it is read here, on the helper's dial socket
    assertEphemeralKeyExchange(sock);
    sock.write('hello\n');
    await until(() => s.seen.bytes >= 6, 'the server to read the bytes');
    assert.equal(s.seen.connections.length, 1);
    assert.equal(s.seen.clientCerts[0], createHash('sha256').update(helper.der).digest('hex'));
  } finally { sock.destroy(); } // a failed assertion must not leave the socket open: the file would hang until its timeout
});

test('S2 the key exchange check refuses what it must: TLS 1.2, a resumed session, a small or static key, an unknown shape; and accepts X25519, P-256, a named hybrid group and the empty answer of Node 24', () => {
  const fake = (over = {}) => ({ getProtocol: () => 'TLSv1.3', getEphemeralKeyInfo: () => ({ type: 'ECDH', name: 'X25519', size: 253 }), isSessionReused: () => false, getCipher: () => ({ name: 'TLS_AES_256_GCM_SHA384' }), ...over });
  assertEphemeralKeyExchange(fake());
  assertEphemeralKeyExchange(fake({ getEphemeralKeyInfo: () => ({ type: 'ECDH', name: 'prime256v1', size: 256 }) }));
  assertEphemeralKeyExchange(fake({ getEphemeralKeyInfo: () => ({ type: 'TLSGroup', name: 'X25519MLKEM768' }) }));
  assertEphemeralKeyExchange(fake({ getEphemeralKeyInfo: () => ({}) }));
  for (const [why, bad] of /** @type {[string, any][]} */ ([
    ['TLS 1.2', fake({ getProtocol: () => 'TLSv1.2', getCipher: () => ({ name: 'ECDHE-RSA-AES256-GCM-SHA384' }) })],
    ['a resumed session', fake({ isSessionReused: () => true })],
    ['a small ECDH key', fake({ getEphemeralKeyInfo: () => ({ type: 'ECDH', name: 'x', size: 128 }) })],
    ['a finite-field DH key', fake({ getEphemeralKeyInfo: () => ({ type: 'DH', size: 2048 }) })],
    ['a TLSGroup with no name', fake({ getEphemeralKeyInfo: () => ({ type: 'TLSGroup' }) })],
    ['no key info at all', fake({ getEphemeralKeyInfo: () => null })],
    ['a TLS 1.2 style cipher on TLS 1.3', fake({ getCipher: () => ({ name: 'AES256-SHA' }) })],
  ])) assert.throws(() => assertEphemeralKeyExchange(bad), assert.AssertionError, why);
});

test('S7 real TLS: a server with another key is refused with dial_pin, gets no client certificate and no application byte', async () => {
  const s = await listen(rogue);
  await assert.rejects(pinnedDial(deps(), o(s.port)), (e) => e instanceof DialError && e.code === 'dial_pin');
  await flush(20);
  assert.equal(s.seen.connections.length, 0, 'the handshake never completed on the server side');
  assert.equal(s.seen.bytes, 0);
  assert.deepEqual(s.seen.clientCerts, []);
});

test('S7 real TLS: the pinned certificate with a different pin value is refused too, and the server sees nothing', async () => {
  const s = await listen(phone);
  await assert.rejects(pinnedDial(deps(), o(s.port, { pin: Buffer.alloc(32, 7) })), (e) => e instanceof DialError && e.code === 'dial_pin');
  await flush(20);
  assert.equal(s.seen.bytes, 0);
  assert.ok(s.seen.clientCerts.every((c) => c === null) || s.seen.clientCerts.length === 0);
});

test('S117 real errors map: a closed port is dial_refused', async () => {
  const port = await new Promise((resolve) => { const t = net.createServer(); t.listen(0, '127.0.0.1', () => { const p = t.address().port; t.close(() => resolve(p)); }); });
  await assert.rejects(pinnedDial(deps(), o(port)), (e) => e instanceof DialError && e.code === 'dial_refused');
});

test('S117 (P31) real sockets: a TCP server that accepts and then never speaks TLS: the dial fails with dial_timeout at exactly 3000 ms of the injected clock (connect AND handshake together, not only connect), the real socket is closed, and the server saw no application byte', async () => {
  let accepted = 0; let closed = 0; let bytes = 0;
  const server = net.createServer((sock) => { accepted += 1; sock.on('data', () => {}); sock.on('error', () => {}); sock.on('close', () => { closed += 1; }); sock.on('data', (d) => { bytes += d.length; }); });
  servers.push(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const d = deps();
  let err = null; let at = null;
  const t0 = d.clock.now();
  const p = pinnedDial(d, o(server.address().port)).then(() => {}, (e) => { err = e; at = d.clock.now() - t0; });
  await until(() => accepted === 1, 'the TCP connection to be accepted');
  await d.clock.run(2999);
  assert.equal(err, null, 'still dialing at 2.999 s: TCP is up, TLS is not');
  await d.clock.run(1);
  await p;
  assert.ok(err instanceof DialError && err.code === 'dial_timeout', String(err?.code));
  assert.equal(at, 3000);
  await until(() => closed === 1, 'the helper to close its socket');
  assert.ok(bytes < 2048, `the server got only a ClientHello (${bytes} bytes), never the client certificate or an application line`);
  assert.equal(d.clock.pending(), 0);
});

test('S1 real TLS: a server that only speaks TLS 1.2 is refused (dial_tls), never used', async () => {
  const server = tls.createServer({ cert: phone.certPem, key: phone.keyPem, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' }, (s) => s.on('error', () => {}));
  server.on('tlsClientError', () => {});
  servers.push(server);
  const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
  await assert.rejects(pinnedDial(deps(), o(port)), (e) => e instanceof DialError && ['dial_tls', 'dial_pin'].includes(e.code));
});

test('S13 real TLS in a child process per hostile variable: the rogue server still gets 0 bytes and no client certificate, the right pin still connects with TLSv1.3', async () => {
  const good = await listen(phone);
  const bad = await listen(rogue);
  const variants = {
    NODE_TLS_REJECT_UNAUTHORIZED: { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    NODE_EXTRA_CA_CERTS: { NODE_EXTRA_CA_CERTS: rogue.crt },
    HTTPS_PROXY: { HTTPS_PROXY: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', ALL_PROXY: 'http://127.0.0.1:9' },
    'NODE_OPTIONS=--tls-max-v1.2': { NODE_OPTIONS: '--tls-max-v1.2' },
    'all together': { NODE_TLS_REJECT_UNAUTHORIZED: '0', NODE_EXTRA_CA_CERTS: rogue.crt, HTTPS_PROXY: 'http://127.0.0.1:9', NODE_OPTIONS: '--tls-max-v1.2' },
  };
  for (const [label, env] of Object.entries(variants)) {
    const before = { bytes: bad.seen.bytes, conns: bad.seen.connections.length, goodConns: good.seen.connections.length };
    const cfg = { helperCert: helper.crt, helperKey: helper.key, phoneCert: phone.crt, roguePort: bad.port, goodPort: good.port };
    const { stdout } = await run(process.execPath, [CHILD, JSON.stringify(cfg)], { env: { PATH: process.env.PATH, ...env }, timeout: 60000 });
    const r = JSON.parse(stdout.trim().split('\n').at(-1));
    assert.deepEqual(r.rogue, { ok: false, code: 'dial_pin' }, label);
    assert.deepEqual(r.good, { ok: true, protocol: 'TLSv1.3', alpn: 'stow/1' }, label);
    assert.equal(bad.seen.bytes, before.bytes, `${label}: rogue got bytes`);
    assert.equal(bad.seen.connections.length, before.conns, `${label}: rogue completed a handshake`);
    await until(() => good.seen.connections.length >= before.goodConns + 1, `the good server to see ${label}`);
    assert.equal(good.seen.connections.length, before.goodConns + 1, label);
  }
  assert.deepEqual(bad.seen.clientCerts, [], 'the rogue server never received a client certificate');
});

// ---- link over real sockets ----

test('S50 real TLS: open is sent, ready makes the link, ping is answered, an MCP line reaches onLine and send reaches the server', async () => {
  const frames = [];
  const s = await listen(phone, (sock) => {
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1); frames.push(line);
        const j = JSON.parse(line);
        if (j.t === 'open') { sock.write('{"t":"ready","v":1,"app":"0.1.0","minHelper":"0.1.0"}\n'); sock.write('{"t":"ping","n":5}\n'); sock.write('{"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n'); }
      }
    });
  });
  const d = deps();
  const sock = await pinnedDial(d, o(s.port));
  const link = await openLink(d, sock, { helperVersion: '0.1.0', clientLabel: 'claude-code', onNotice: () => {}, onApprovalWait: () => {}, waitForApproval: true });
  const lines = [];
  link.onLine((l) => lines.push(Buffer.from(l).toString('utf8')));
  await flush(30);
  assert.deepEqual({ ...link.ready }, { app: '0.1.0', minHelper: '0.1.0' });
  assert.equal(frames[0], '{"t":"open","v":1,"helper":"0.1.0","client":"claude-code"}');
  link.send(Buffer.from('{"jsonrpc":"2.0","id":2,"method":"tools/call"}'));
  await flush(30);
  assert.ok(frames.includes('{"t":"pong","n":5}'), JSON.stringify(frames));
  assert.ok(frames.includes('{"jsonrpc":"2.0","id":2,"method":"tools/call"}'));
  assert.deepEqual(lines, ['{"jsonrpc":"2.0","id":1,"result":{"ok":true}}']);
  link.close();
  await flush(10);
  assert.equal(sock.destroyed, true);
});

test('S11 real TLS: a server that completes TLS and then closes without a word makes the link attempt fail with dial_closed (a rejected client certificate shows up this way)', async () => {
  const s = await listen(phone, (sock) => sock.end());
  const d = deps();
  const sock = await pinnedDial(d, o(s.port));
  await assert.rejects(openLink(d, sock, { helperVersion: '0.1.0', clientLabel: '', onNotice: () => {}, waitForApproval: true }), (e) => e instanceof DialError && e.code === 'dial_closed' && e.byeReason === null);
});
