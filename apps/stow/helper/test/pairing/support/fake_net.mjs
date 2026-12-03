// Hand-written fakes of node:net and node:tls for the shell tests: a listener that is fed accepted sockets by the test,
// raw sockets that record destroy(), a TLSSocket that records its constructor options and is brought up by the test
// (event `secure`, as a server-side TLSSocket made with `new tls.TLSSocket(raw, {isServer: true})` emits it).
import { EventEmitter } from 'node:events';
import { FakeClock } from './connect_env.mjs';

export class FakeRaw extends EventEmitter {
  constructor(remoteAddress, remotePort = 40000) { super(); this.remoteAddress = remoteAddress; this.remotePort = remotePort; this.destroyed = false; this.written = []; this.ended = false; }
  write(c) { this.written.push(Buffer.from(c)); return true; }
  end() { this.ended = true; }
  destroy() { if (this.destroyed) return this; this.destroyed = true; process.nextTick(() => this.emit('close', false)); return this; }
  setNoDelay() { return this; } setKeepAlive() { return this; } setTimeout() { return this; } pause() { return this; } resume() { return this; } unref() { return this; } ref() { return this; }
}

export class FakeServer extends EventEmitter {
  constructor(onConn) { super(); if (onConn) this.on('connection', onConn); this.closed = false; this.listenArgs = null; this._addr = null; }
  listen(...a) {
    const opts = typeof a[0] === 'object' ? a[0] : { port: a[0], host: typeof a[1] === 'string' ? a[1] : undefined };
    const cb = a.find((x) => typeof x === 'function');
    this.listenArgs = opts; this._addr = { address: opts.host ?? '::', family: 'IPv4', port: opts.port || 49517 };
    process.nextTick(() => { if (cb) cb(); this.emit('listening'); });
    return this;
  }
  address() { return this._addr; }
  close(cb) { this.closed = true; process.nextTick(() => { this.emit('close'); if (cb) cb(); }); return this; }
  unref() { return this; } ref() { return this; }
  /** the test pushes an accepted raw socket */
  accept(raw) { this.emit('connection', raw); return raw; }
}

export function makeFakeNet({ interfaces, routeIp } = {}) {
  const net = { servers: [], connects: [], rawDialed: [] };
  net.createServer = (...a) => { const cb = a.find((x) => typeof x === 'function'); const s = new FakeServer(cb); net.servers.push(s); return s; };
  net.connect = (...a) => {
    const o = typeof a[0] === 'object' ? a[0] : { port: a[0], host: typeof a[1] === 'string' ? a[1] : 'localhost' };
    const cb = a.find((x) => typeof x === 'function');
    const raw = new FakeRaw(o.host, o.port);
    raw.connectOptions = o;
    net.connects.push({ host: o.host, port: o.port, raw });
    if (cb) raw.once('connect', cb);
    return raw;
  };
  net.networkInterfaces = () => interfaces ?? ({ eth0: [{ address: '192.168.1.23', netmask: '255.255.255.0', family: 'IPv4', internal: false, cidr: '192.168.1.23/24', mac: '00:00:00:00:00:00' }] });
  net.routeAddress = async () => (routeIp === undefined ? '192.168.1.23' : routeIp);
  return net;
}

export function makeFakeTls() {
  const tls = { sockets: [], contexts: [] };
  class FakeTLSSocket extends EventEmitter {
    constructor(raw, opts) {
      super(); this.raw = raw; this.opts = opts; this.written = []; this.destroyed = false; this.alpnProtocol = false; this.peer = null; this.sync = tls.inConnectCallback === true;
      tls.sockets.push(this);
      raw.on?.('close', () => { this.destroyed = true; process.nextTick(() => this.emit('close', false)); });
      raw.on?.('data', (d) => this.emit('data', d));
    }
    get remoteAddress() { return this.raw.remoteAddress; }
    get remotePort() { return this.raw.remotePort; }
    getPeerCertificate() { return this.peer ? { raw: this.peer } : {}; }
    getProtocol() { return 'TLSv1.3'; }
    write(c) { this.written.push(Buffer.from(c)); return true; }
    end() { this.ended = true; }
    destroy() { this.destroyed = true; this.raw.destroy?.(); process.nextTick(() => this.emit('close', false)); return this; }
    setNoDelay() { return this; } setKeepAlive() { return this; } setTimeout() { return this; } pause() { return this; } resume() { return this; } unref() { return this; } ref() { return this; }
    /** the test brings TLS up: certificate (or none) and ALPN */
    up({ der = null, alpn = 'stow/1' } = {}) { this.peer = der; this.alpnProtocol = alpn; this.emit('secure'); }
    /** the peer sends bytes */
    feed(text) { this.emit('data', Buffer.from(text)); }
    lines() { return Buffer.concat(this.written).toString('utf8').split('\n').filter(Boolean); }
  }
  tls.TLSSocket = FakeTLSSocket;
  tls.createSecureContext = (o) => { const c = { fake: true, o }; tls.contexts.push(c); return c; };
  tls.connect = () => { throw new Error('the fake tls has no connect'); };
  tls.createServer = () => { throw new Error('the fake tls has no createServer'); };
  return tls;
}
