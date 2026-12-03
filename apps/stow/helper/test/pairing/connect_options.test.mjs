// createPairingContext, pairingTlsOptions, wrapPairingSocket (api 7.2, spec 3.1, S1/M38, S38 source rule) and source rules of the connect shell.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import { createPairingContext, pairingTlsOptions, wrapPairingSocket } from '../../src/connect.mjs';
import { refIdentity } from '../crypto/support/der.mjs';
import { Prng } from '../crypto/support/prng.mjs';
import { makeFakeTls, FakeRaw } from './support/fake_net.mjs';

const idOf = (seed) => { const p = new Prng(seed); return refIdentity((n) => p.bytes(n)); };

test('S1 createPairingContext: the TLS versions are in the context (minVersion and maxVersion TLSv1.3), made with the cert and key given', () => {
  const fakeTls = makeFakeTls();
  const id = idOf('opts/ctx');
  const sc = createPairingContext({ tls: fakeTls }, { certPem: id.pem, keyPem: id.keyPem });
  assert.equal(fakeTls.contexts.length, 1, 'one context');
  assert.equal(sc, fakeTls.contexts[0], 'the returned value is what createSecureContext returned');
  const o = fakeTls.contexts[0].o;
  assert.equal(o.minVersion, 'TLSv1.3');
  assert.equal(o.maxVersion, 'TLSv1.3');
  assert.equal(o.cert, id.pem);
  assert.equal(o.key, id.keyPem);
});

test('S38 pairingTlsOptions: exactly { secureContext, isServer: true, requestCert: true, rejectUnauthorized: false, ALPNProtocols: [stow/1] } and nothing else (no versions, no handshakeTimeout)', () => {
  const sc = { marker: 1 };
  assert.deepStrictEqual(pairingTlsOptions(sc), { secureContext: sc, isServer: true, requestCert: true, rejectUnauthorized: false, ALPNProtocols: ['stow/1'] });
  assert.equal(pairingTlsOptions(sc).secureContext, sc);
  const a = pairingTlsOptions(sc), b = pairingTlsOptions(sc);
  assert.deepStrictEqual(a, b);
  assert.notEqual(a.ALPNProtocols, b.ALPNProtocols, 'a fresh array each time (no shared mutable state)');
});

test('S38 wrapPairingSocket: new TLSSocket(raw, pairingTlsOptions(secureContext)) on the injected tls, one socket per call, returned as is', () => {
  const fakeTls = makeFakeTls();
  const sc = { marker: 2 };
  const raw = new FakeRaw('10.0.0.5');
  const s = wrapPairingSocket({ tls: fakeTls }, raw, sc);
  assert.equal(fakeTls.sockets.length, 1);
  assert.equal(s, fakeTls.sockets[0]);
  assert.equal(s.raw, raw);
  assert.deepStrictEqual(s.opts, pairingTlsOptions(sc));
  const raw2 = new FakeRaw('10.0.0.6');
  const s2 = wrapPairingSocket({ tls: fakeTls }, raw2, sc);
  assert.notEqual(s2, s);
  assert.deepStrictEqual(s2.opts, s.opts, 'forward and reverse use the same options value');
});

async function listenPairing(id) {
  const sc = createPairingContext({ tls }, { certPem: id.pem, keyPem: id.keyPem });
  const seen = { secure: 0, alpn: null, peer: null };
  const srv = net.createServer((raw) => {
    const t = wrapPairingSocket({ tls }, raw, sc);
    t.on('secure', () => { seen.secure++; seen.alpn = t.alpnProtocol; seen.peer = t.getPeerCertificate(true).raw; t.end('x'); });
    t.on('error', () => {}); raw.on('error', () => {});
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, port: srv.address().port, seen };
}

test('S1 M38 createPairingContext + wrapPairingSocket over real sockets: a TLS 1.3 client with a certificate gets TLS 1.3 and its certificate is seen; a TLS 1.2-only client is refused (versions are in the context, not in the options)', async () => {
  const server = idOf('opts/real/server'), client = idOf('opts/real/client');
  const { srv, port, seen } = await listenPairing(server);
  try {
    const ok = await new Promise((res) => { const c = tls.connect({ host: '127.0.0.1', port, cert: client.pem, key: client.keyPem, minVersion: 'TLSv1.3', ALPNProtocols: ['stow/1'], rejectUnauthorized: false }, () => res(c.getProtocol())); c.on('error', () => res('error')); c.on('data', () => {}); });
    assert.equal(ok, 'TLSv1.3');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(seen.secure, 1);
    assert.equal(seen.alpn, 'stow/1');
    assert.deepEqual(seen.peer, client.der);
    const old = await new Promise((res) => { const c = tls.connect({ host: '127.0.0.1', port, maxVersion: 'TLSv1.2', cert: client.pem, key: client.keyPem, rejectUnauthorized: false }, () => res(`connected ${c.getProtocol()}`)); c.on('error', (e) => res(`refused ${e.code ?? e.message}`)); });
    assert.match(old, /^refused/, 'a TLS 1.2-only client must be refused');
    assert.equal(seen.secure, 1, 'and never reaches the application');
  } finally { srv.close(); }
});

test('S9 wrapPairingSocket over real sockets: a client with no certificate shows an empty object (raw is not a Buffer), a client that offers no ALPN completes the handshake with alpnProtocol false (the machine must refuse both)', async () => {
  const server = idOf('opts/real2/server');
  const { srv, port, seen } = await listenPairing(server);
  try {
    await new Promise((res) => { const c = tls.connect({ host: '127.0.0.1', port, minVersion: 'TLSv1.3', ALPNProtocols: ['stow/1'], rejectUnauthorized: false }, () => res()); c.on('error', () => res()); c.on('data', () => {}); });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(seen.secure, 1);
    assert.equal(Buffer.isBuffer(seen.peer), false, 'no client certificate: raw is not a Buffer');
    const client = idOf('opts/real2/client');
    await new Promise((res) => { const c = tls.connect({ host: '127.0.0.1', port, minVersion: 'TLSv1.3', cert: client.pem, key: client.keyPem, rejectUnauthorized: false }, () => res()); c.on('error', () => res()); c.on('data', () => {}); });
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(seen.alpn, false, 'a client that offers no ALPN completes the handshake');
  } finally { srv.close(); }
});

// ---------------------------------------------------------------- source rules
const SRC = new URL('../../src/', import.meta.url);
const code = (f) => fs.readFileSync(new URL(f, SRC), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1 ');
const allSrc = () => fs.readdirSync(SRC).filter((f) => f.endsWith('.mjs')).map((f) => [f, code(f)]);

test('S38 source rule: exactly one `new ...TLSSocket(` in src (inside wrapPairingSocket in connect.mjs), and no tls.createServer in connect.mjs', () => {
  const hits = allSrc().flatMap(([f, c]) => [...c.matchAll(/new\s+[\w.]*TLSSocket\s*\(/g)].map(() => f));
  assert.deepEqual(hits, ['connect.mjs'], 'one construction, in connect.mjs');
  assert.doesNotMatch(code('connect.mjs'), /tls\.createServer/);
});

test('S138 source rule: the QR payload (qrPayloadText, the machine method qrPayload) is touched only in qr.mjs, pairing.mjs and connect.mjs, and connect.mjs never prints it', () => {
  for (const [f, c] of allSrc()) {
    if (['qr.mjs', 'pairing.mjs', 'connect.mjs', 'constants.mjs'].includes(f)) continue;
    assert.doesNotMatch(c, /qrPayloadText\s*\(|\.qrPayload\s*\(|STOW1/, `${f} touches the QR payload`);
  }
  const c = code('connect.mjs');
  assert.ok((c.match(/qrSink/g) ?? []).length >= 1, 'connect.mjs hands the payload to deps.qrSink');
  assert.doesNotMatch(c, /(print|write|log)\w*\([^)]*qrPayload/);
});

test('S146 source rule: nothing in src writes to the terminal except terminal.mjs, texts.mjs and real_deps.mjs (no console., no process.stdout/stderr, no stdout.write)', () => {
  for (const [f, c] of allSrc()) {
    if (f === 'terminal.mjs' || f === 'texts.mjs' || f === 'real_deps.mjs') continue;
    assert.doesNotMatch(c, /console\./, f);
    assert.doesNotMatch(c, /process\.(stdout|stderr)/, f);
    assert.doesNotMatch(c, /std(out|err)\.write\(/, `${f} writes to a stream directly`);
  }
});

test('S34 source rule: the pairing listener is never bound to 0.0.0.0 or ::', () => {
  const c = code('connect.mjs');
  assert.doesNotMatch(c, /['"]0\.0\.0\.0['"]|['"]::['"]/);
});
