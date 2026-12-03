// FakeLink: a PhoneLink for RunSession tests (api-link-v1 7.3). Lines are bytes WITHOUT the 0x0A (both directions).
export class FakeLink {
  constructor({ app = '0.1.0', minHelper = '0.1.0', host = '192.168.1.23', port = 41234, initProtocolVersion = '2025-11-25', autoInit = true } = {}) {
    this.ready = { app, minHelper };
    this.address = { host, port };
    this.sent = [];            // Buffers, one trailing 0x0A removed if the session added one
    this.sentRaw = [];
    this.closed = false;
    this.lineHandlers = []; this.controlHandlers = []; this.closeHandlers = [];
    this.initProtocolVersion = initProtocolVersion;
    this.autoInit = autoInit;
    this.onMcp = null;         // (msg, link) => void : scripted phone behaviour for non-init requests
  }
  send(line) {
    const b = Buffer.from(line);
    this.sentRaw.push(b);
    const n = b.length && b[b.length - 1] === 0x0a ? b.subarray(0, b.length - 1) : b;
    this.sent.push(Buffer.from(n));
    let j = null; try { j = JSON.parse(n.toString('utf8')); } catch { /* not JSON */ }
    if (j && this.autoInit && j.method === 'initialize' && typeof j.id === 'string' && j.id.startsWith('stow-h-')) {
      queueMicrotask(() => this.emitLine(JSON.stringify({ jsonrpc: '2.0', id: j.id, result: { protocolVersion: this.initProtocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'stow-phone', version: '0.1.0' } } })));
    } else if (j && this.onMcp) {
      queueMicrotask(() => this.onMcp(j, this));
    }
  }
  onLine(cb) { this.lineHandlers.push(cb); }
  onControl(cb) { this.controlHandlers.push(cb); }
  onClose(cb) { this.closeHandlers.push(cb); }
  close() { if (this.closed) return; this.closed = true; for (const h of this.closeHandlers) h('closed'); }
  // ---- test side ----
  emitLine(l) { for (const h of this.lineHandlers) h(Buffer.from(l)); }
  emitControl(frame) { for (const h of this.controlHandlers) h(frame); }
  emitClose(reason = 'closed') { this.closed = true; for (const h of this.closeHandlers) h(reason); }
  json() { return this.sent.map((b) => { try { return JSON.parse(b.toString('utf8')); } catch { return b.toString('utf8'); } }); }
  methods() { return this.json().map((j) => j.method ?? (j.result !== undefined ? 'result' : '?')); }
  calls() { return this.json().filter((j) => j.method === 'tools/call'); }
}
