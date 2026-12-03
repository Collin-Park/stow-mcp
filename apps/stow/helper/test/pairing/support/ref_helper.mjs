// A second, independent implementation of the helper pairing machine (api-link-v1 7.1, spec 2.4 and 2.8), written from the
// documents. It exists so that the checkers (order checker, attack simulator, squatter scenario) can be tested before any
// logic is written: they must pass on this correct machine and must catch each deliberately broken variant (`mutants`).
// The tests of the real HelperPairing run the same scenarios on the real class.
import * as ref from '../../crypto/support/ref.mjs';
import { EMPTY32 } from './phone.mjs';

const ALPN = 'stow/1';
const LIMITS = { pool: 8, perSource: 2, challenged: 4 };

function normaliseCode(text) {
  const t = String(text).replace(/[ -]/g, '');
  return /^[0-9]{6}$/.test(t) ? t : null;
}
const sanitize = (raw) => {
  let s = String(raw).replace(/[^\p{L}\p{Nd} ._'-]/gu, '');
  s = s.replace(/ +/g, ' ').trim();
  s = [...s].slice(0, 32).join('').trim();
  return s === '' ? 'Unnamed' : s;
};

export class ReferenceHelper {
  constructor(o) {
    this.o = o;
    this.mut = o.mutants ?? {};
    this.profile = { fpPBinding: true, ...(o.profile ?? {}) };
    this.random = o.randomBytes;
    this.identity = o.identity;
    this.fpH = ref.fp(Buffer.from(o.identity.certDer));
    this.s = Buffer.from(o.secret ?? this.random(16));
    this.k = ref.K(this.profile.kNoS ? Buffer.alloc(16) : this.s, this.fpH);
    this.hostLabel = o.hostLabel;
    this.now = o.now;
    this._state = 'LISTENING';
    this.secretLive = true;
    this.pool = new Map(); // conn -> { conn, address, seq, sub: 'PEER'|'CHALLENGED'|'DIALED', tls: bool, fpP, der, port, com, nh, via }
    this.seq = 0;
    this.verified = null; // the conn that won the reveal
    this.wrong = new Set();
    this.wrongCount = 0;
    this.codeOk = false;
    this.allowSeen = false;
    this.anyHello = false;
    this.codeP = null;
    this.rec = null;
    this.cur = null; // data of the verified conn
  }
  get state() { return this._state; }
  qrPayload(ip, port) { return ref.qrPayload(this.fpH, this.s, ip, port); }
  snapshot() {
    return {
      state: this._state, secretLive: this.secretLive,
      conns: [...this.pool.values()].map((c) => ({ conn: c.conn, sub: c.sub })),
      wrongCodes: this.wrongCount, attemptsLeft: 3 - this.wrongCount, codeOk: this.codeOk, allowSeen: this.allowSeen,
    };
  }
  fpPeff(fpP) { return this.profile.fpPBinding ? fpP : EMPTY32; }

  handle(e) {
    try { return this._handle(e) ?? []; } catch (err) { if (this.mut.rethrow) throw err; return []; }
  }

  _fail(print, out, extra = []) {
    const eff = [...extra];
    for (const c of this.pool.keys()) eff.push({ type: 'close', conn: c });
    this.pool.clear();
    eff.push({ type: 'close_listener' }, { type: 'drop_secrets' });
    if (print) eff.push({ type: 'print', id: print, params: {} });
    eff.push({ type: 'finish', outcome: 'failed', reason: print ?? 'failed' });
    this.secretLive = false;
    this._state = 'FAILED';
    out.push(...eff);
    return out;
  }
  _drop(conn, out) { if (this.pool.delete(conn)) { /* released */ } out.push({ type: 'close', conn }); }
  _closeConn(conn, out) {
    const c = this.pool.get(conn);
    if (!c) { out.push({ type: 'close', conn }); return; }
    if (!this.mut.releaseOnTlsResult) this.pool.delete(conn);
    out.push({ type: 'close', conn });
  }
  _peers() { return [...this.pool.values()].filter((c) => c.sub === 'PEER'); }

  _accept(e, out) {
    if (this._state !== 'LISTENING') return out;
    const peers = this._peers();
    const bySource = new Map();
    for (const p of peers) bySource.set(p.address, [...(bySource.get(p.address) ?? []), p]);
    const same = bySource.get(e.address) ?? [];
    if (this.mut.plainEviction) {
      if (peers.length >= LIMITS.pool) { const oldest = peers.sort((a, b) => a.seq - b.seq)[0]; this._closeConn(oldest.conn, out); }
    } else if (same.length >= LIMITS.perSource) {
      const oldest = same.sort((a, b) => a.seq - b.seq)[0];
      this._closeConn(oldest.conn, out);
    } else if (peers.length >= LIMITS.pool) {
      let max = 0;
      for (const l of bySource.values()) max = Math.max(max, l.length);
      const candidates = [...bySource.values()].filter((l) => l.length === max);
      candidates.sort((a, b) => Math.min(...a.map((x) => x.seq)) - Math.min(...b.map((x) => x.seq)));
      const oldest = candidates[0].sort((a, b) => a.seq - b.seq)[0];
      this._closeConn(oldest.conn, out);
    }
    this.pool.set(e.conn, { conn: e.conn, address: e.address, seq: this.seq++, sub: 'PEER', tls: false });
    out.push({ type: 'timer_start', id: `tls5:${e.conn}`, ms: 5000 });
    return out;
  }

  _handle(e) {
    const out = [];
    switch (e.type) {
      case 'start':
        if (this.started) return out;
        this.started = true; this._state = 'LISTENING';
        out.push({ type: 'timer_start', id: 'listen180', ms: 180000 }, { type: 'timer_start', id: 'offer20', ms: 20000 });
        return out;
      case 'tcp_accept': return this._accept(e, out);
      case 'tcp_dialed':
        if (this._state !== 'REVERSE_DIAL') return out;
        out.push({ type: 'timer_cancel', id: 'dial20' });
        this.pool.set(e.conn, { conn: e.conn, address: e.address, seq: this.seq++, sub: 'DIALED', tls: false });
        out.push({ type: 'timer_start', id: `tls5:${e.conn}`, ms: 5000 });
        return out;
      case 'tls_up': {
        const c = this.pool.get(e.conn);
        if (!c || c.tls) return out;
        if (!['LISTENING', 'REVERSE_DIAL'].includes(this._state)) return out;
        if (e.peerCertDer == null || e.alpn !== ALPN) { this._closeConn(e.conn, out); out.push({ type: 'timer_cancel', id: `tls5:${e.conn}` }); return out; }
        c.tls = true; c.der = Buffer.from(e.peerCertDer); c.fpP = ref.fp(c.der); c.addr = e.address; c.tport = e.port;
        out.push({ type: 'timer_cancel', id: `tls5:${e.conn}` }, { type: 'timer_start', id: `hello5:${e.conn}`, ms: 5000 });
        return out;
      }
      case 'frame': return this._frame(e, out);
      case 'bad_line': {
        if (['LISTENING', 'REVERSE_DIAL'].includes(this._state)) { this._closeConn(e.conn, out); return out; }
        if (this._state === 'WAIT_HUMAN' || this._state === 'PENDING' || this._state === 'REVERSE_CHALLENGED') { if (e.conn === this.verified || this._state === 'REVERSE_CHALLENGED') return this._fail('connect.failed_protocol', out); }
        return out;
      }
      case 'closed': {
        const c = this.pool.get(e.conn);
        if (c && !this.mut.releaseOnTlsResult) this.pool.delete(e.conn);
        if (this._state === 'WAIT_HUMAN' || this._state === 'PENDING') { if (e.conn === this.verified) return this._fail('connect.failed_phone_closed', out); }
        if (this._state === 'REVERSE_CHALLENGED' && c && c.sub === 'CHALLENGED') return this._fail('connect.failed_phone_closed', out);
        return out;
      }
      case 'timer': return this._timer(e.id, out);
      case 'code': return this._code(e, out);
      case 'key_p':
        if (this._state === 'LISTENING' || this._state === 'REVERSE_DIAL') {
          for (const cn of [...this.pool.keys()]) this._closeConn(cn, out);
          if (this._state === 'LISTENING') out.push({ type: 'close_listener' });
          this._state = 'REVERSE_DIAL';
          out.push({ type: 'print', id: 'connect.reverse_ask_address', params: {} }, { type: 'timer_start', id: 'dial20', ms: 20000 });
        }
        return out;
      case 'cancel':
        if (['LISTENING', 'REVERSE_DIAL', 'REVERSE_CHALLENGED', 'WAIT_HUMAN', 'PENDING'].includes(this._state)) return this._fail('connect.failed_cancelled', out);
        return out;
      case 'reverse_failed':
        if (this._state === 'REVERSE_DIAL') for (const cn of [...this.pool.keys()]) this._closeConn(cn, out);
        return out;
      case 'store_done':
        if (this._state !== 'PAIRED') return out;
        if (e.ok) { out.push({ type: 'close_listener' }, { type: 'link_test', record: this.rec }, { type: 'print', id: 'connect.testing_link', params: {} }); return out; }
        this._state = 'FAILED';
        out.push({ type: 'print', id: 'connect.failed_store', params: {} }, { type: 'finish', outcome: 'failed', reason: 'store' });
        return out;
      case 'link_test':
        if (this._state !== 'PAIRED') return out;
        if (e.ok) {
          this._state = 'TESTED';
          out.push({ type: 'print', id: 'connect.paired_tested', params: { name: this.rec.phoneLabel } }, { type: 'print', id: 'connect.next_step', params: {} }, { type: 'finish', outcome: 'paired_tested' });
        } else {
          this._state = 'UNTESTED';
          out.push({ type: 'print', id: 'connect.paired_untested', params: {} }, { type: 'print', id: 'connect.causes', params: {} }, { type: 'print', id: 'connect.next_step', params: {} }, { type: 'finish', outcome: 'paired_untested' });
        }
        return out;
      default: return out;
    }
  }

  _timer(id, out) {
    const [kind, connS] = id.split(':');
    const conn = connS === undefined ? null : Number(connS);
    if (kind === 'tls5' || kind === 'hello5' || kind === 'reveal2') {
      if (kind === 'reveal2' && this._state === 'REVERSE_CHALLENGED' && this.pool.has(conn)) return this._fail('connect.failed_timeout', out);
      if (['LISTENING', 'REVERSE_DIAL'].includes(this._state)) {
        if (this.mut.releaseOnTlsResult) { out.push({ type: 'close', conn }); return out; }
        this._closeConn(conn, out);
      }
      return out;
    }
    switch (id) {
      case 'listen180': if (['LISTENING', 'REVERSE_DIAL', 'REVERSE_CHALLENGED'].includes(this._state)) return this._fail('connect.failed_timeout', out); return out;
      case 'offer20': if (this._state === 'LISTENING' && !this.anyHello) out.push({ type: 'print', id: 'connect.offer_reverse', params: {} }); return out;
      case 'human300': if (this._state === 'WAIT_HUMAN') return this._fail('connect.failed_timeout', out); return out;
      case 'pending20': if (this._state === 'PENDING') return this._fail('connect.failed_timeout', out); return out;
      case 'dial20': if (this._state === 'REVERSE_DIAL') out.push({ type: 'print', id: 'connect.reverse_failed', params: {} }); return out;
      default: return out;
    }
  }

  _frame(e, out) {
    const f = e.frame;
    const c = this.pool.get(e.conn);
    if (this._state === 'LISTENING' || this._state === 'REVERSE_DIAL') {
      if (!c) return out;
      if (this._state === 'REVERSE_DIAL' && c.sub !== 'DIALED') { this._closeConn(e.conn, out); return out; }
      if (f.t === 'hello' && c.tls && c.sub !== 'CHALLENGED') return this._hello(e, c, out);
      if (f.t === 'reveal' && c.sub === 'CHALLENGED') return this._reveal(e, c, out);
      this._closeConn(e.conn, out);
      return out;
    }
    if (this._state === 'REVERSE_CHALLENGED') {
      if (f.t === 'reveal' && c && c.sub === 'CHALLENGED') return this._reveal(e, c, out);
      return this._fail('connect.failed_protocol', out);
    }
    if (this._state === 'WAIT_HUMAN') {
      if (f.t === 'allow' && e.conn === this.verified && !this.allowSeen) {
        this.allowSeen = true;
        if (this.codeOk || this.mut.confirmOnAllowAlone) return this._toPending(out);
        return out;
      }
      return this._fail('connect.failed_protocol', out);
    }
    if (this._state === 'PENDING') {
      if (f.t === 'done' && e.conn === this.verified) {
        this._state = 'PAIRED';
        out.push({ type: 'timer_cancel', id: 'pending20' });
        if (!this.mut.writeBeforeDone) out.push({ type: 'write_store', record: this.rec });
        return out;
      }
      return this._fail('connect.failed_protocol', out);
    }
    return out;
  }

  _hello(e, c, out) {
    const f = e.frame;
    const ok = f.v === 1 && f.m === 'qr' && Buffer.isBuffer(f.com) && f.com.length === 32 && Buffer.isBuffer(f.mac0) && f.mac0.length === 32;
    const fpPused = this.mut.fpPFromFrame && f.fpP ? Buffer.from(f.fpP) : c.fpP;
    const good = ok && (this.mut.skipMac0 || ref.mac0(this.k, this.fpPeff(fpPused), f.com).equals(f.mac0));
    if (!good) {
      if (this.mut.burnOnBadMac) { this.secretLive = false; }
      this._closeConn(e.conn, out);
      out.push({ type: 'timer_cancel', id: `hello5:${e.conn}` });
      return out;
    }
    const challenged = [...this.pool.values()].filter((x) => x.sub === 'CHALLENGED').length;
    if (challenged >= LIMITS.challenged && !this.mut.noChallengedCap) { this._closeConn(e.conn, out); return out; }
    this.anyHello = true;
    c.sub = 'CHALLENGED'; c.com = Buffer.from(f.com); c.helloName = f.name; c.helloPort = f.port;
    c.nh = this.mut.constantNh ? Buffer.alloc(16, 0x99) : Buffer.from(this.random(16));
    out.push({ type: 'timer_cancel', id: `hello5:${e.conn}` }, { type: 'send', conn: e.conn, frame: { t: 'challenge', v: 1, nh: c.nh, name: this.hostLabel } }, { type: 'timer_start', id: `reveal2:${e.conn}`, ms: 2000 });
    if (this._state === 'REVERSE_DIAL') this._state = 'REVERSE_CHALLENGED';
    return out;
  }

  _reveal(e, c, out) {
    const f = e.frame;
    const fpPused = this.mut.fpPFromFrame && f.fpP ? Buffer.from(f.fpP) : c.fpP;
    const good = Buffer.isBuffer(f.np) && f.np.length === 16 && Buffer.isBuffer(f.mac) && f.mac.length === 32
      && ref.commit(f.np).equals(c.com) && ref.macP(this.k, this.fpPeff(fpPused), this.fpH, c.nh, f.np).equals(f.mac);
    if (!good) {
      if (this._state === 'REVERSE_CHALLENGED') return this._fail('connect.failed_protocol', out);
      this._closeConn(e.conn, out);
      return out;
    }
    if (!this.mut.noBurn) this.secretLive = false;
    for (const cn of [...this.pool.keys()]) if (cn !== e.conn) { this.pool.delete(cn); out.push({ type: 'close', conn: cn }); }
    if (!this.mut.noBurn) out.push({ type: 'close_listener' });
    out.push({ type: 'timer_cancel', id: 'listen180' }, { type: 'timer_cancel', id: 'offer20' });
    const np = Buffer.from(f.np);
    this.cur = { conn: e.conn, fpP: c.fpP, der: c.der, nh: c.nh, np, name: sanitize(c.helloName), port: c.helloPort, addr: c.addr };
    this.codeP = ref.codeP(this.k, this.fpPeff(c.fpP), this.fpH, c.nh, np);
    this.verified = e.conn;
    this.pool.get(e.conn).sub = 'CHALLENGED';
    this.pool.clear(); this.pool.set(e.conn, { conn: e.conn, sub: 'CHALLENGED', address: c.address, tls: true });
    this._state = 'WAIT_HUMAN';
    out.push({ type: 'timer_cancel', id: `reveal2:${e.conn}` },
      { type: 'send', conn: e.conn, frame: { t: 'proof', mac: ref.macH(this.k, this.fpH, this.fpPeff(c.fpP), np, c.nh) } },
      { type: 'timer_start', id: 'human300', ms: this.mut.human120 ? 120000 : 300000 },
      { type: 'print', id: 'connect.phone_prompt', params: { name: this.cur.name, shortId: ref.shortId(c.fpP) } });
    return out;
  }

  _code(e, out) {
    if (this._state !== 'WAIT_HUMAN' || this.codeOk) return out;
    const v = normaliseCode(e.text);
    if (v === null) { if (this.mut.countMalformed) { this.wrongCount++; } out.push({ type: 'print', id: 'connect.code_malformed', params: {} }); return out; }
    if (v === this.codeP) {
      this.codeOk = true;
      if (this.allowSeen) return this._toPending(out);
      return out;
    }
    if (this.wrong.has(v) && !this.mut.countRepeats) { out.push({ type: 'print', id: 'connect.code_repeat', params: {} }); return out; }
    this.wrong.add(v); this.wrongCount++;
    if (this.wrongCount >= 3) { const conn = this.verified; return this._fail('connect.failed_codes', out, [{ type: 'close', conn }]); }
    out.push({ type: 'print', id: 'connect.code_wrong', params: { left: 3 - this.wrongCount } });
    return out;
  }

  _toPending(out) {
    const cur = this.cur;
    this._state = 'PENDING';
    const pemBody = Buffer.from(cur.der).toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '');
    this.rec = {
      id: ref.longId(this.fpH), fpH: ref.b64u(this.fpH), fpP: ref.b64u(cur.fpP),
      phoneCertPem: `-----BEGIN CERTIFICATE-----\n${pemBody}\n-----END CERTIFICATE-----\n`,
      certPem: this.identity.certPem, keyPem: this.identity.keyPem, phoneLabel: cur.name, host: cur.addr, port: cur.port,
      createdAt: new Date(this.now()).toISOString(), lastUsedAt: null, state: 'active',
    };
    out.push({ type: 'send', conn: cur.conn, frame: { t: 'confirm', mac: ref.confirm(this.k, this.fpPeff(cur.fpP), this.fpH, cur.nh, cur.np) } },
      { type: 'timer_cancel', id: 'human300' }, { type: 'timer_start', id: 'pending20', ms: this.mut.pending10 ? 10000 : 20000 });
    if (this.mut.writeBeforeDone) out.push({ type: 'write_store', record: this.rec });
    return out;
  }
}
