// FakeSocket (a real Duplex stream, so `on('data')` and `for await` both work) and FakeTls (per-address behaviors).
import { Duplex } from 'node:stream';
import { sha256 } from './util.mjs';

export class FakeSocket extends Duplex {
  constructor({ host = '0.0.0.0', port = 0 } = {}) {
    super({ allowHalfOpen: false });
    this.host = host; this.port = port;
    this.written = [];        // one Buffer per write() call
    this.keepAlive = [];      // [enable, initialDelay] per setKeepAlive call
    this.noDelay = [];
    this.alpnProtocol = 'stow/1';
    this.authorized = true;
    this.clientCertPresented = null;
    this.remoteAddress = host; this.remotePort = port;
    this.destroyedWith = null;
  }
  _read() {}
  _write(chunk, enc, cb) { this.written.push(Buffer.from(chunk)); cb(); this.onWrite?.(Buffer.from(chunk)); }
  _destroy(e, cb) { this.destroyedWith = e ?? null; cb(e); }
  setKeepAlive(on, ms) { this.keepAlive.push([on, ms]); return this; }
  setNoDelay(v = true) { this.noDelay.push(v); return this; }
  setTimeout() { return this; }
  ref() { return this; } unref() { return this; }
  getProtocol() { return 'TLSv1.3'; }
  getPeerCertificate() { return this.peerCert ? { raw: this.peerCert } : {}; }
  /** Everything written so far as text. */
  writtenText() { return Buffer.concat(this.written).toString('utf8'); }
  /** Complete lines written so far (split on 0x0A), as Buffers without the 0x0A. */
  writtenLines() {
    const all = Buffer.concat(this.written);
    const lines = []; let start = 0;
    for (let i = 0; i < all.length; i++) if (all[i] === 0x0a) { lines.push(all.subarray(start, i)); start = i + 1; }
    return lines;
  }
  writtenJson() { return this.writtenLines().map((l) => JSON.parse(l.toString('utf8'))); }
  /** The phone sends bytes. */
  feed(data) { this.push(Buffer.isBuffer(data) ? data : Buffer.from(data)); }
  /** The phone closes the connection (FIN). */
  peerClose() { this.push(null); }
}

/**
 * FakeTls. `behavior(host, port, index)` returns the script of one attempt:
 *  { type: 'refuse'|'unreachable'|'hang'|'error', code?, message?, after? }
 *  { type: 'server', after?, certPem, certDer, phone?: (socket, clock) => void }   (a TLS server with that certificate)
 * Verification mirrors Node: with rejectUnauthorized true a server certificate that is not in `ca` fails with
 * DEPTH_ZERO_SELF_SIGNED_CERT before checkServerIdentity; with rejectUnauthorized false nothing is checked.
 */
export class FakeTls {
  constructor({ clock, behavior }) {
    this.clock = clock;
    this.behavior = behavior;
    this.attempts = [];
    this.perHost = new Map();
    this.created = [];     // createSecureContext / TLSSocket / createServer calls
    this.connect = this.connect.bind(this);
    this.createSecureContext = (opts) => { const c = { fake: 'secureContext', opts }; this.created.push({ kind: 'createSecureContext', opts }); return c; };
    this.createServer = (opts) => { this.created.push({ kind: 'createServer', opts }); throw new Error('FakeTls.createServer is not scripted in this test'); };
    const self = this;
    this.TLSSocket = class { constructor(raw, opts) { self.created.push({ kind: 'TLSSocket', raw, opts }); this.raw = raw; this.opts = opts; } };
  }
  connect(options, cb) {
    const host = options.host; const port = options.port;
    const index = this.perHost.get(host) ?? 0;
    this.perHost.set(host, index + 1);
    const sock = new FakeSocket({ host, port });
    const attempt = { at: this.clock.now(), host, port, options, socket: sock, index, outcome: null, outcomeAt: null };
    this.attempts.push(attempt);
    if (cb) sock.once('secureConnect', cb);
    const script = typeof this.behavior === 'function' ? this.behavior(host, port, index) : this.behavior;
    const after = script?.after ?? 0;
    const fail = (e) => {
      if (sock.destroyed) return;
      attempt.outcome = e.code ?? e.message; attempt.outcomeAt = this.clock.now();
      queueMicrotask(() => { if (!sock.destroyed) sock.destroy(e); });
    };
    const mkErr = (code, message) => Object.assign(new Error(message ?? code), { code });
    if (!script || script.type === 'hang') return sock;
    const fire = () => {
      if (sock.destroyed) return;
      switch (script.type) {
        case 'refuse': return fail(mkErr('ECONNREFUSED'));
        case 'unreachable': return fail(mkErr(script.code ?? 'EHOSTUNREACH'));
        case 'error': return fail(mkErr(script.code, script.message));
        case 'server': {
          if (options.rejectUnauthorized !== false) {
            const ca = options.ca ?? [];
            if (!ca.includes(script.certPem)) return fail(mkErr('DEPTH_ZERO_SELF_SIGNED_CERT', 'self-signed certificate'));
            const r = options.checkServerIdentity?.(host, { raw: script.certDer });
            if (r instanceof Error) return fail(r);
          }
          sock.peerCert = script.certDer;
          sock.clientCertPresented = options.cert ?? null;
          attempt.outcome = 'connected'; attempt.outcomeAt = this.clock.now();
          sock.emit('secureConnect');
          script.phone?.(sock, this.clock);
          return undefined;
        }
        default: throw new Error(`unknown fake behavior ${script.type}`);
      }
    };
    if (after > 0) this.clock.setTimer(after, fire); else queueMicrotask(fire);
    return sock;
  }
  hosts() { return [...new Set(this.attempts.map((a) => a.host))]; }
  attemptsTo(host) { return this.attempts.filter((a) => a.host === host); }
}

/** A fake server certificate (opaque DER bytes and a PEM string) with a known SHA-256. */
export function fakeServerCert(tag) {
  const der = Buffer.from(sha256(`der/${tag}`).toString('hex') + sha256(`der2/${tag}`).toString('hex'), 'hex');
  return { certDer: der, certPem: `-----BEGIN CERTIFICATE-----\nFAKE-${tag}\n-----END CERTIFICATE-----\n`, pin: sha256(der) };
}

/**
 * A scripted phone for a connected FakeSocket: parses the lines the helper writes, answers `open` with `ready`
 * (after `readyAfter` ms, or `bye`, or never), answers the replayed `initialize` (id stow-h-*), and records MCP lines.
 */
const later = (clock, ms, fn) => { if (ms > 0) clock.setTimer(ms, fn); else queueMicrotask(fn); };
export function scriptedPhone(o = {}) {
  const st = { opens: [], mcp: [], controls: [], sockets: [] };
  const fn = (socket, clock) => {
    st.sockets.push(socket);
    let buf = Buffer.alloc(0);
    socket.onWrite = (c) => {
      buf = Buffer.concat([buf, c]);
      for (;;) {
        const i = buf.indexOf(0x0a); if (i < 0) break;
        const line = buf.subarray(0, i); buf = buf.subarray(i + 1);
        let j; try { j = JSON.parse(line.toString('utf8')); } catch { continue; }
        if (j.t !== undefined) {
          st.controls.push(j);
          if (j.t === 'open') {
            st.opens.push(j);
            if (o.bye) later(clock, o.readyAfter ?? 0, () => socket.feed(`${JSON.stringify({ t: 'bye', reason: o.bye })}\n`));
            else if (o.neverReady) { /* silence */ }
            else if (o.closeInstead) later(clock, o.readyAfter ?? 0, () => socket.peerClose());
            else later(clock, o.readyAfter ?? 0, () => socket.feed(`${JSON.stringify({ t: 'ready', v: 1, app: o.app ?? '0.1.0', minHelper: o.minHelper ?? '0.1.0' })}\n`));
          }
          if (j.t === 'ping') socket.feed(`${JSON.stringify({ t: 'pong', n: j.n })}\n`);
        } else {
          st.mcp.push(j);
          if (j.method === 'initialize' && typeof j.id === 'string' && j.id.startsWith('stow-h-')) {
            socket.feed(`${JSON.stringify({ jsonrpc: '2.0', id: j.id, result: { protocolVersion: o.protocolVersion ?? '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'stow-phone', version: '0.1.0' } } })}\n`);
          } else if (j.method === 'tools/call' && o.onCall) {
            o.onCall(j, socket, clock);
          }
        }
      }
    };
  };
  fn.state = st;
  return fn;
}
