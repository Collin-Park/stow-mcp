// Environment for runConnect over REAL loopback sockets and TLS, with a fake clock, a fake terminal and a real temporary store.
// The phone is an independent double: real TLS client with the client certificate of a reference identity, frames written by
// support/wire.mjs (own encoder), all MAC work by support/phone.mjs (own copy of Appendix B). Nothing here imports src/ except
// the module under test (connect.mjs) and the package files that `install` copies.
import net from 'node:net';
import tls from 'node:tls';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Prng } from '../../crypto/support/prng.mjs';
import { refIdentity, pemOf } from '../../crypto/support/der.mjs';
import { ScriptedPhone, parseQr } from './phone.mjs';
import * as ref from '../../crypto/support/ref.mjs';
import { encodeLine, LineReader } from './wire.mjs';

export const HELPER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

export class FakeClock {
  constructor() { this.t = 0; this.timers = new Map(); this.n = 0; }
  now() { return this.t; }
  setTimer(ms, cb) { const id = this.n++; this.timers.set(id, { due: this.t + ms, cb, n: id }); return { cancel: () => { this.timers.delete(id); } }; }
  pending() { return this.timers.size; }
  advance(ms) {
    const end = this.t + ms;
    for (;;) {
      let next = null;
      for (const x of this.timers.values()) if (x.due <= end && (!next || x.due < next.due || (x.due === next.due && x.n < next.n))) next = x;
      if (!next) break;
      this.timers.delete(next.n); this.t = next.due; next.cb();
    }
    this.t = end;
  }
}

class FakeStdin {
  constructor() { this.q = []; this.waiters = []; this.closed = false; }
  push(text) { const b = Buffer.from(text); const w = this.waiters.shift(); if (w) w({ value: b, done: false }); else this.q.push(b); }
  close() { this.closed = true; for (const w of this.waiters.splice(0)) w({ value: undefined, done: true }); }
  [Symbol.asyncIterator]() {
    return { next: () => (this.q.length ? Promise.resolve({ value: this.q.shift(), done: false }) : this.closed ? Promise.resolve({ value: undefined, done: true }) : new Promise((res) => this.waiters.push(res))), return: async () => ({ value: undefined, done: true }) };
  }
}

/** counting and fault-injecting wrapper around fs/promises: every call is one operation; `killAt` throws on that operation and all later ones */
export function faultFs(real, killAt = Infinity) {
  const ops = []; let n = 0;
  const wrap = (name) => async (...a) => {
    n++; ops.push({ n, name, path: typeof a[0] === 'string' ? a[0] : undefined, flags: typeof a[1] === 'string' ? a[1] : undefined });
    if (n >= killAt) throw Object.assign(new Error('SimulatedKill'), { simulatedKill: true });
    const r = await real[name](...a);
    if (name === 'open' && r && typeof r === 'object') {
      for (const m of ['write', 'writeFile', 'sync', 'datasync', 'close', 'chmod']) {
        if (typeof r[m] === 'function') {
          const orig = r[m].bind(r);
          r[m] = async (...b) => {
            n++; ops.push({ n, name: `file.${m}` });
            // A simulated kill ends the process, and the operating system closes every descriptor of a dead process. So the real handle of a `close` is
            // always closed, and only then does the kill throw: a handle that is left to the garbage collector is an error on Node 26 (a FileHandle closed during garbage collection).
            if (n >= killAt) { if (m === 'close') await orig(...b).catch(() => {}); throw Object.assign(new Error('SimulatedKill'), { simulatedKill: true }); }
            return orig(...b);
          };
        }
      }
    }
    return r;
  };
  const fsx = {};
  for (const name of ['open', 'mkdir', 'rename', 'readFile', 'readdir', 'lstat', 'rm', 'writeFile', 'realpath', 'stat', 'unlink', 'copyFile', 'chmod', 'symlink', 'readlink', 'rmdir', 'appendFile', 'access', 'mkdtemp', 'utimes']) if (typeof real[name] === 'function') fsx[name] = wrap(name);
  fsx.ops = ops; fsx.count = () => n;
  return fsx;
}

/** byte-exact snapshot of a directory tree: path -> content hash (and mode) */
export function snapshotTree(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p);
      if (e.isDirectory()) { out[`${rel}/`] = 'dir'; walk(p); } else out[rel] = `${crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')}:${(fs.statSync(p).mode & 0o777).toString(8)}`;
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return out;
}

export function makeEnv(label, o = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stow-connect-'));
  const prng = new Prng(`connect/${label}`);
  const clock = new FakeClock();
  const stdin = new FakeStdin();
  const out = [], err = [];
  const handlers = [];
  const captured = { secureContext: [], tlsSocket: [], listens: [], connects: [] };
  const rawTls = tls;
  class SpyTLSSocket extends rawTls.TLSSocket { constructor(raw, opts) { super(raw, opts); captured.tlsSocket.push({ raw, opts }); } }
  const realNetServer = net.createServer;
  const spyNet = {
    createServer: (...a) => { const s = realNetServer(...a); const l = s.listen.bind(s); s.listen = (...b) => { captured.listens.push(b[0]); return l(...b); }; return s; },
    connect: (...a) => { captured.connects.push(a[0]); return net.connect(...a); },
    networkInterfaces: () => o.interfaces ?? ({ lo: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true, cidr: '127.0.0.1/8', mac: '00:00:00:00:00:00' }] }),
    routeAddress: async () => (o.routeIp === undefined ? '127.0.0.1' : o.routeIp),
  };
  const spyTls = {
    connect: rawTls.connect, createServer: rawTls.createServer,
    createSecureContext: (opts) => { captured.secureContext.push(opts); return rawTls.createSecureContext(opts); },
    TLSSocket: SpyTLSSocket,
  };
  const fsx = faultFs(fsp, o.killAt);
  let qrPayload = null; let resolveQr; const qrSeen = new Promise((r) => { resolveQr = r; });
  const deps = {
    stdin, stdout: { write: (c) => { out.push(String(c)); return true; }, isTTY: o.isTTY ?? true, columns: o.columns ?? 120, rows: o.rows ?? 50 },
    stderr: { write: (c) => { err.push(String(c)); return true; }, isTTY: false },
    isTTY: o.isTTY ?? true, env: { HOME: dir, XDG_STATE_HOME: path.join(dir, 'state'), ...(o.env ?? {}) }, cwd: dir, homedir: dir, platform: o.platform ?? 'linux',
    clock, randomBytes: (n) => prng.bytes(n), net: spyNet, tls: spyTls, fs: fsx, spawn: o.spawn ?? (async () => ({ code: 127, stdout: '', stderr: 'no such program' })),
    hostname: 'Test-Mac', execPath: process.execPath, scriptPath: path.join(dir, 'npx-cache', '_npx', 'abc', 'node_modules', 'stow-mcp', 'bin', 'stow-mcp.mjs'),
    nodeVersion: o.nodeVersion ?? '22.14.0', uid: typeof process.getuid === 'function' ? process.getuid() : null, packageRoot: HELPER_DIR,
    installLines: JSON.parse(fs.readFileSync(path.join(HELPER_DIR, 'install-lines.json'), 'utf8')), toolsJson: JSON.parse(fs.readFileSync(path.join(HELPER_DIR, 'src/tools.json'), 'utf8')),
    onSignal: (sig, cb) => { handlers.push({ sig, cb }); return () => { const i = handlers.findIndex((h) => h.cb === cb); if (i >= 0) handlers.splice(i, 1); }; },
    allowLoopback: true,
    qrSink: (p) => { qrPayload = p; resolveQr(p); },
  };
  if (o.net) deps.net = o.net;
  if (o.tls) deps.tls = o.tls;
  const storeDir = path.join(dir, 'state', 'stow-mcp');
  const intervals = [];
  return {
    dir, deps, clock, stdin, out, err, handlers, captured, prng, storeDir, fsx,
    text: () => out.join(''), errText: () => err.join(''), all: () => out.join('') + err.join(''),
    qrSeen, qrPayload: () => qrPayload,
    sigint: () => { for (const h of [...handlers]) if (h.sig === 'SIGINT') h.cb(); },
    pairingFiles: () => { try { return fs.readdirSync(path.join(storeDir, 'pairings')).sort(); } catch { return []; } },
    cleanup: () => { for (const i of intervals) clearInterval(i); stdin.close(); fs.rmSync(dir, { recursive: true, force: true }); },
    /** poll until `pred()` or fail after real `ms` */
    async until(pred, what, ms = 8000) { const end = Date.now() + ms; while (!pred()) { if (Date.now() > end) throw new Error(`timeout waiting for ${what}\n--- stdout ---\n${out.join('').slice(-600)}\n--- stderr ---\n${err.join('').slice(-300)}`); await new Promise((r) => setTimeout(r, 5)); } },
    autoNo() { let seen = 0; const iv = setInterval(() => { const n = (out.join('').match(/\[y\/N\]/g) ?? []).length; while (seen < n) { seen++; stdin.push('n\n'); } }, 10); intervals.push(iv); return () => clearInterval(iv); },
  };
}

/** The phone side over real TLS. */
export class RealPhone {
  constructor(env, label, { listenerPort } = {}) {
    const p = new Prng(`phone/${label}`);
    this.id = refIdentity((n) => p.bytes(n));
    this.p = p; this.env = env;
    // The port of the phone's session listener goes into `hello`. With no port given, a free one is found just before `hello` (ensurePort),
    // so two test files that run at the same time never fight over one fixed port.
    this.ownPort = listenerPort === undefined;
    this.sp = new ScriptedPhone({ der: this.id.der, random: (n) => p.bytes(n), name: 'Test Phone', port: listenerPort ?? 50555 });
    this.reader = null; this.sock = null; this.helperDer = null;
  }
  scan(payload) { this.sp.scan(payload); this.qr = parseQr(payload); }
  /** forward: dial the helper's pairing listener; resolves false when the pin fails (nothing is sent) */
  async dial(host, port, { tlsOpts = {} } = {}) {
    const sock = await new Promise((resolve, reject) => {
      const s = tls.connect({ host, port, cert: this.id.pem, key: this.id.keyPem, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ALPNProtocols: ['stow/1'], rejectUnauthorized: false, checkServerIdentity: () => undefined, ...tlsOpts }, () => resolve(s));
      s.once('error', reject);
    });
    return this.adopt(sock);
  }
  adopt(sock) {
    this.sock = sock; this.reader = new LineReader(sock);
    this.helperDer = sock.getPeerCertificate(true).raw;
    if (!this.sp.tlsUp(this.helperDer)) { sock.destroy(); return false; }
    return true;
  }
  send(frame) { this.sock.write(encodeLine(frame)); }
  async next(ms = 5000) { return this.reader.next(ms); }
  async ensurePort() { if (this.ownPort) { this.sp.port = await freePort(); this.ownPort = false; } }
  async hello() { await this.ensurePort(); this.send(this.sp.helloFrame()); }
  async reveal() { const ch = await this.next(); const rv = this.sp.onChallenge(ch); if (!rv) throw new Error('challenge refused'); this.send(rv); return ch; }
  async proof() { const pr = await this.next(); if (!this.sp.onProof(pr)) throw new Error('proof refused'); return pr; }
  allow() { this.send(this.sp.tapAllow()); }
  async confirmThenDone() { const c = await this.next(); const d = this.sp.onConfirm(c); if (!d) throw new Error('confirm refused'); this.send(d); return c; }
  close() { try { this.sock?.destroy(); } catch { /* closed */ } }
  /** the phone's session listener for the link test: answers `open` with `ready` */
  async startSessionListener() {
    await this.ensurePort();
    const helperPem = pemOf('CERTIFICATE', this.helperDer);
    const server = tls.createServer({ cert: this.id.pem, key: this.id.keyPem, ca: [helperPem], requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ALPNProtocols: ['stow/1'] }, (s) => {
      const r = new LineReader(s);
      r.next(8000).then((f) => { if (f.t === 'open') s.write(encodeLine({ t: 'ready', v: 1, app: '1.0.0', minHelper: '0.1.0' })); }).catch(() => {});
      s.on('error', () => {});
    });
    server.on('tlsClientError', () => {});
    await new Promise((r) => server.listen(this.sp.port, '127.0.0.1', r));
    this.listener = server;
    return server;
  }
  async stop() { this.close(); if (this.listener) await new Promise((r) => this.listener.close(r)); }
}

export async function freePort() {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}
export function parsePayload(text) { return parseQr(text); }
export { ref };
