// The checker's own line encoder and reader for the pairing frames (never src/frames.mjs): one JSON object per line, "t" first,
// byte fields as base64url without padding.
const BYTE_FIELDS = new Set(['com', 'mac0', 'nh', 'np', 'mac']);

export function encodeLine(frame) {
  const o = { t: frame.t };
  for (const [k, v] of Object.entries(frame)) if (k !== 't' && v !== undefined) o[k] = Buffer.isBuffer(v) ? v.toString('base64url') : v;
  return `${JSON.stringify(o)}\n`;
}
export function decodeLine(line) {
  const o = JSON.parse(line);
  for (const k of BYTE_FIELDS) if (typeof o[k] === 'string') o[k] = Buffer.from(o[k], 'base64url');
  return o;
}
export class LineReader {
  constructor(sock) {
    this.buf = ''; this.lines = []; this.waiters = []; this.closed = false;
    sock.on('data', (d) => { this.buf += d.toString('utf8'); let i; while ((i = this.buf.indexOf('\n')) >= 0) { this.lines.push(this.buf.slice(0, i)); this.buf = this.buf.slice(i + 1); } this.flush(); });
    const end = () => { this.closed = true; this.flush(); };
    sock.on('close', end); sock.on('end', end); sock.on('error', end);
  }
  flush() { while (this.waiters.length && (this.lines.length || this.closed)) { const w = this.waiters.shift(); if (this.lines.length) w.res(decodeLine(this.lines.shift())); else w.rej(new Error('connection closed')); } }
  next(ms = 5000) { return new Promise((res, rej) => { const w = { res, rej }; this.waiters.push(w); const t = setTimeout(() => { const i = this.waiters.indexOf(w); if (i >= 0) { this.waiters.splice(i, 1); rej(new Error('timeout waiting for a frame')); } }, ms); const done = () => clearTimeout(t); w.res = (v) => { done(); res(v); }; w.rej = (e) => { done(); rej(e); }; this.flush(); }); }
  /** true when the peer sent nothing and closed */
  async closedWithin(ms) { const end = Date.now() + ms; while (!this.closed && Date.now() < end) await new Promise((r) => setTimeout(r, 5)); return this.closed; }
  get leftover() { return this.lines.length; }
}
