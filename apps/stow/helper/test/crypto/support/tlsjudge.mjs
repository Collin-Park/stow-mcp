// Mutual TLS 1.3 between the certificates under test and a second stack (openssl s_client / s_server), plus Node <-> Node.
import tls from 'node:tls';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const listen = (server) => new Promise((res) => server.listen(0, '127.0.0.1', () => res(server.address().port)));

/** Node server (identity `srv`, trusts `cli`) and Node client (identity `cli`, trusts `srv`), both TLS 1.3 only. */
export async function nodeToNode(srv, cli) {
  const seen = { serverPeer: null, clientPeer: null, serverAuthorized: null, protocol: null, data: null };
  const server = tls.createServer({ cert: srv.certPem, key: srv.keyPem, ca: [cli.certPem], requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' }, (s) => {
    seen.serverPeer = s.getPeerCertificate(true).raw;
    seen.serverAuthorized = s.authorized;
    s.on('data', (d) => { seen.data = d.toString(); s.end('pong'); });
    s.on('error', () => {});
  });
  const port = await listen(server);
  try {
    await new Promise((resolve, reject) => {
      const c = tls.connect({ host: '127.0.0.1', port, cert: cli.certPem, key: cli.keyPem, ca: [srv.certPem], minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', rejectUnauthorized: true, checkServerIdentity: () => undefined }, () => {
        seen.clientPeer = c.getPeerCertificate(true).raw;
        seen.protocol = c.getProtocol();
        c.write('ping');
      });
      c.on('data', () => {});
      c.on('close', resolve);
      c.on('error', reject);
    });
  } finally { server.close(); }
  return seen;
}

function runOpenssl(args, { input = '', timeoutMs = 20000 } = {}) {
  return new Promise((resolve) => {
    const p = spawn('openssl', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => { clearTimeout(t); resolve({ code, out, err }); });
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}

/** openssl s_client (identity `cli`) against a Node server (identity `srv`). Returns the Node server's view and openssl's output. */
export async function opensslClientToNodeServer(srv, cli) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stow-tls-'));
  const seen = { serverPeer: null, authorized: null, error: null };
  const server = tls.createServer({ cert: srv.certPem, key: srv.keyPem, ca: [cli.certPem], requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' }, (s) => {
    seen.serverPeer = s.getPeerCertificate(true).raw;
    seen.authorized = s.authorized;
    s.on('data', () => {}); s.on('error', () => {}); s.end('bye');
  });
  server.on('tlsClientError', (e) => { seen.error = e.message; });
  const port = await listen(server);
  try {
    fs.writeFileSync(path.join(dir, 'srv.pem'), srv.certPem);
    fs.writeFileSync(path.join(dir, 'cli.pem'), cli.certPem);
    fs.writeFileSync(path.join(dir, 'cli.key'), cli.keyPem, { mode: 0o600 });
    const r = await runOpenssl(['s_client', '-connect', `127.0.0.1:${port}`, '-tls1_3', '-cert', path.join(dir, 'cli.pem'), '-key', path.join(dir, 'cli.key'), '-CAfile', path.join(dir, 'srv.pem'), '-verify_return_error', '-brief'], { input: 'hello\n' });
    return { seen, openssl: r };
  } finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}

/** openssl s_server (identity `srv`, requires and trusts `cli`) against a Node client (identity `cli`). */
export async function nodeClientToOpensslServer(srv, cli) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stow-tls-'));
  try {
    fs.writeFileSync(path.join(dir, 'srv.pem'), srv.certPem);
    fs.writeFileSync(path.join(dir, 'srv.key'), srv.keyPem, { mode: 0o600 });
    fs.writeFileSync(path.join(dir, 'cli.pem'), cli.certPem);
    // pick a free port first, then give it to s_server
    const probe = tls.createServer();
    const port = await listen(probe);
    await new Promise((r) => probe.close(r));
    const srvProc = spawn('openssl', ['s_server', '-accept', `127.0.0.1:${port}`, '-tls1_3', '-cert', path.join(dir, 'srv.pem'), '-key', path.join(dir, 'srv.key'), '-Verify', '1', '-CAfile', path.join(dir, 'cli.pem'), '-verify_return_error', '-www'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let log = '';
    srvProc.stdout.on('data', (d) => { log += d; });
    srvProc.stderr.on('data', (d) => { log += d; });
    await new Promise((r) => setTimeout(r, 400));
    const result = { connected: false, protocol: null, peer: null, error: null, log: () => log };
    try {
      await new Promise((resolve) => {
        const c = tls.connect({ host: '127.0.0.1', port, cert: cli.certPem, key: cli.keyPem, ca: [srv.certPem], minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', rejectUnauthorized: true, checkServerIdentity: () => undefined }, () => {
          result.connected = true; result.protocol = c.getProtocol(); result.peer = c.getPeerCertificate(true).raw;
          c.write('GET / HTTP/1.0\r\n\r\n');
        });
        c.on('data', () => {});
        c.on('close', resolve);
        c.on('error', (e) => { result.error = e.message; resolve(); });
        setTimeout(resolve, 8000);
      });
    } finally { srvProc.kill('SIGKILL'); }
    return result;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/**
 * Two trust anchors of different random names; an attacker certificate that copies one anchor's subject and serial with another key.
 * Returns what the server saw: `connected` must be false (refused inside the handshake).
 */
export async function forgedAnchorAttempt(anchorA, anchorB, forged) {
  const seen = { secureConnection: false, clientError: null };
  const server = tls.createServer({ cert: anchorA.certPem, key: anchorA.keyPem, ca: [anchorA.certPem, anchorB.certPem], requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3' }, (s) => {
    seen.secureConnection = true; s.on('error', () => {}); s.end();
  });
  server.on('tlsClientError', (e) => { seen.clientError = e.code || e.message; });
  const port = await listen(server);
  try {
    await new Promise((resolve) => {
      const c = tls.connect({ host: '127.0.0.1', port, cert: forged.pem, key: forged.keyPem, ca: [anchorA.certPem], minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', rejectUnauthorized: true, checkServerIdentity: () => undefined }, () => { c.write('x'); });
      c.on('data', () => {});
      c.on('close', resolve);
      c.on('error', () => resolve());
      setTimeout(resolve, 4000);
    });
    await new Promise((r) => setTimeout(r, 100));
  } finally { server.close(); }
  return seen;
}
