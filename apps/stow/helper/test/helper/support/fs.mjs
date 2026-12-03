// FakeFs: in-memory file tree with modes, owners, symlinks, `wx`, umask ignored (so explicit modes are visible),
// an operation log and "kill after N operations" fault injection. Shape = FsLike of src/cli.mjs
// (open, mkdir, rename, readFile, readdir, lstat, rm, writeFile, realpath), POSIX paths only.
import path from 'node:path/posix';

export class SimulatedKill extends Error {
  constructor() { super('simulated kill'); this.name = 'SimulatedKill'; }
}

function err(code, syscall, p) {
  const e = new Error(`${code}: ${syscall} '${p}'`);
  e.code = code; e.syscall = syscall; e.path = p;
  return e;
}

const S_IFDIR = 0o040000, S_IFREG = 0o100000, S_IFLNK = 0o120000;

export class FakeFs {
  /** @param {{ now?: () => number, uid?: number }} [o] */
  constructor(o = {}) {
    this.now = o.now ?? (() => 0);
    this.uid = o.uid ?? 1000;
    this.nodes = new Map();          // normalized path -> node
    this.nodes.set('/', { type: 'dir', mode: 0o755, uid: 0, mtimeMs: 0 });
    this.ops = [];                   // { op, path, ... } of every call that reached the fake
    this.killAfter = null;           // number of further operations allowed before the process "dies"
    this.dead = false;
    this.hooks = {};                 // { before(op, path, info) }
    this.chmodCalls = [];
  }

  // ---- test-side helpers (not part of FsLike, do not count as operations) ----
  _norm(p) { return path.resolve('/', String(p).replaceAll('\\', '/')); }
  mkdirp(p, { mode = 0o700, uid = this.uid } = {}) {
    const parts = this._norm(p).split('/').filter(Boolean);
    let cur = '';
    for (const part of parts) {
      cur += `/${part}`;
      if (!this.nodes.has(cur)) this.nodes.set(cur, { type: 'dir', mode, uid, mtimeMs: this.now() });
    }
  }
  put(p, data = '', { mode = 0o600, uid = this.uid, mtimeMs = this.now(), dirMode = 0o700 } = {}) {
    const n = this._norm(p);
    this.mkdirp(path.dirname(n), { mode: dirMode, uid });
    this.nodes.set(n, { type: 'file', mode, uid, data: Buffer.from(data), mtimeMs });
  }
  symlink(p, target, { uid = this.uid } = {}) {
    const n = this._norm(p);
    this.mkdirp(path.dirname(n));
    this.nodes.set(n, { type: 'symlink', mode: 0o777, uid, target, mtimeMs: this.now() });
  }
  setMode(p, mode) { this.nodes.get(this._norm(p)).mode = mode; }
  setOwner(p, uid) { this.nodes.get(this._norm(p)).uid = uid; }
  setMtime(p, ms) { this.nodes.get(this._norm(p)).mtimeMs = ms; }
  exists(p) { return this.nodes.has(this._norm(p)); }
  node(p) { return this.nodes.get(this._norm(p)); }
  text(p) { return this.nodes.get(this._norm(p)).data.toString('utf8'); }
  /** All file paths below dir (sorted). */
  files(dir = '/') {
    const d = this._norm(dir);
    return [...this.nodes.entries()].filter(([k, v]) => v.type === 'file' && (k === d || k.startsWith(d === '/' ? '/' : `${d}/`))).map(([k]) => k).sort();
  }
  list(dir) {
    const d = this._norm(dir);
    return [...this.nodes.keys()].filter((k) => k !== d && path.dirname(k) === d).map((k) => path.basename(k)).sort();
  }
  /** A byte-exact picture of the tree: path -> "type mode uid hexdata". */
  snapshot(dir = '/') {
    const d = this._norm(dir);
    const out = {};
    for (const [k, v] of [...this.nodes.entries()].sort()) {
      if (k !== '/' && !(k === d || d === '/' || k.startsWith(`${d}/`))) continue;
      out[k] = `${v.type} ${v.mode.toString(8)} ${v.uid} ${v.data ? v.data.toString('hex') : (v.target ?? '')}`;
    }
    return out;
  }
  /** Every file below dir whose bytes contain needle. */
  filesContaining(needle, dir = '/') {
    return this.files(dir).filter((f) => this.nodes.get(f).data.toString('utf8').includes(needle));
  }
  /** Power cycle after a simulated kill: the content stays, the process is new. */
  revive() { this.dead = false; this.killAfter = null; }
  opsOf(kind) { return this.ops.filter((o) => o.op === kind); }

  // ---- operation accounting ----
  _tick(op, p, extra = {}) {
    if (this.dead) throw new SimulatedKill();
    if (this.killAfter !== null) {
      if (this.killAfter <= 0) { this.dead = true; throw new SimulatedKill(); }
      this.killAfter -= 1;
    }
    this.ops.push({ op, path: p === undefined ? undefined : this._norm(p), ...extra });
    this.hooks.before?.(op, p === undefined ? undefined : this._norm(p), extra);
  }

  _resolve(p, { followLast = true } = {}) {
    // resolve symlinks of every component; the last one only when followLast
    let parts = this._norm(p).split('/').filter(Boolean);
    let cur = '';
    let hops = 0;
    for (let i = 0; i < parts.length; i++) {
      const next = `${cur}/${parts[i]}`;
      const n = this.nodes.get(next);
      const last = i === parts.length - 1;
      if (n && n.type === 'symlink' && (!last || followLast)) {
        if (++hops > 20) throw err('ELOOP', 'resolve', p);
        const target = path.resolve(path.dirname(next), n.target);
        parts = [...target.split('/').filter(Boolean), ...parts.slice(i + 1)];
        cur = '';
        i = -1;
        continue;
      }
      cur = next;
    }
    return cur === '' ? '/' : cur;
  }

  _stats(n) {
    const typeBits = n.type === 'dir' ? S_IFDIR : n.type === 'symlink' ? S_IFLNK : S_IFREG;
    return {
      mode: typeBits | n.mode, uid: n.uid, gid: n.uid, size: n.data ? n.data.length : 0,
      mtimeMs: n.mtimeMs, mtime: new Date(n.mtimeMs), ctimeMs: n.mtimeMs, birthtimeMs: n.mtimeMs,
      isFile: () => n.type === 'file', isDirectory: () => n.type === 'dir', isSymbolicLink: () => n.type === 'symlink',
    };
  }

  // ---- FsLike ----
  async lstat(p) {
    this._tick('lstat', p);
    const r = this._resolve(p, { followLast: false });
    const n = this.nodes.get(r);
    if (!n) throw err('ENOENT', 'lstat', p);
    return this._stats(n);
  }
  async realpath(p) {
    this._tick('realpath', p);
    const r = this._resolve(p);
    if (!this.nodes.has(r)) throw err('ENOENT', 'realpath', p);
    return r;
  }
  async mkdir(p, opts = {}) {
    const mode = typeof opts === 'number' ? opts : opts.mode ?? 0o777;
    const recursive = typeof opts === 'object' && opts.recursive === true;
    this._tick('mkdir', p, { mode, recursive });
    const n = this._norm(p);
    if (this.nodes.has(n)) {
      if (recursive && this.nodes.get(n).type === 'dir') return undefined;
      throw err('EEXIST', 'mkdir', p);
    }
    let first;
    const toMake = [];
    let cur = n;
    while (!this.nodes.has(cur)) { toMake.unshift(cur); cur = path.dirname(cur); if (cur === '/') break; }
    if (toMake.length > 1 && !recursive) throw err('ENOENT', 'mkdir', p);
    for (const d of toMake) {
      this.nodes.set(d, { type: 'dir', mode, uid: this.uid, mtimeMs: this.now() });
      first ??= d;
    }
    return recursive ? first : undefined;
  }
  async readFile(p, opts) {
    this._tick('readFile', p);
    const r = this._resolve(p);
    const n = this.nodes.get(r);
    if (!n) throw err('ENOENT', 'open', p);
    if (n.type !== 'file') throw err('EISDIR', 'read', p);
    const enc = typeof opts === 'string' ? opts : opts?.encoding;
    return enc ? n.data.toString(enc) : Buffer.from(n.data);
  }
  async readdir(p, opts) {
    this._tick('readdir', p);
    const r = this._resolve(p);
    const n = this.nodes.get(r);
    if (!n) throw err('ENOENT', 'scandir', p);
    if (n.type !== 'dir') throw err('ENOTDIR', 'scandir', p);
    const names = this.list(r);
    if (opts && typeof opts === 'object' && opts.withFileTypes) {
      return names.map((name) => {
        const c = this.nodes.get(`${r === '/' ? '' : r}/${name}`);
        return { name, isFile: () => c.type === 'file', isDirectory: () => c.type === 'dir', isSymbolicLink: () => c.type === 'symlink' };
      });
    }
    return names;
  }
  async rename(a, b) {
    this._tick('rename', a, { to: this._norm(b) });
    const ra = this._resolve(a, { followLast: false });
    const n = this.nodes.get(ra);
    if (!n) throw err('ENOENT', 'rename', a);
    const rb = this._resolve(b, { followLast: false });
    if (!this.nodes.has(path.dirname(rb))) throw err('ENOENT', 'rename', b);
    this.nodes.delete(ra);
    this.nodes.set(rb, n);
    return undefined;
  }
  async rm(p, opts = {}) {
    this._tick('rm', p, { force: !!opts.force, recursive: !!opts.recursive });
    const r = this._resolve(p, { followLast: false });
    const n = this.nodes.get(r);
    if (!n) { if (opts.force) return undefined; throw err('ENOENT', 'rm', p); }
    if (n.type === 'dir') {
      if (!opts.recursive) throw err('ERR_FS_EISDIR', 'rm', p);
      for (const k of [...this.nodes.keys()]) if (k === r || k.startsWith(`${r}/`)) this.nodes.delete(k);
      return undefined;
    }
    this.nodes.delete(r);
    return undefined;
  }
  async writeFile(p, data, opts = {}) {
    const o = typeof opts === 'string' ? { encoding: opts } : opts;
    const flag = o.flag ?? 'w';
    const mode = o.mode ?? 0o666;
    const h = await this.open(p, flag, mode);
    await h.writeFile(data);
    await h.close();
  }
  async open(p, flags = 'r', mode = 0o666) {
    const f = String(flags);
    this._tick('open', p, { flags: f, mode });
    const r = this._resolve(p);
    let n = this.nodes.get(r);
    const creating = /[wa]/.test(f);
    if (creating) {
      if (/x/.test(f) && n) throw err('EEXIST', 'open', p);
      if (!this.nodes.has(path.dirname(r))) throw err('ENOENT', 'open', p);
      if (!n) { n = { type: 'file', mode, uid: this.uid, data: Buffer.alloc(0), mtimeMs: this.now() }; this.nodes.set(r, n); }
      else if (/w/.test(f)) { n.data = Buffer.alloc(0); n.mtimeMs = this.now(); }
    } else if (!n) throw err('ENOENT', 'open', p);
    if (n.type !== 'file') throw err('EISDIR', 'open', p);
    const fake = this;
    let closed = false;
    return {
      async write(data, ...rest) {
        fake._tick('write', p);
        const buf = typeof data === 'string' ? Buffer.from(data, typeof rest[1] === 'string' ? rest[1] : 'utf8') : Buffer.from(data);
        n.data = Buffer.concat([n.data, buf]); n.mtimeMs = fake.now();
        return { bytesWritten: buf.length, buffer: data };
      },
      async writeFile(data, wopts) {
        fake._tick('write', p);
        const buf = typeof data === 'string' ? Buffer.from(data, typeof wopts === 'string' ? wopts : wopts?.encoding ?? 'utf8') : Buffer.from(data);
        n.data = Buffer.concat([n.data, buf]); n.mtimeMs = fake.now();
      },
      async appendFile(data) { return this.writeFile(data); },
      async sync() { fake._tick('sync', p); },
      async datasync() { fake._tick('sync', p); },
      async readFile(ropts) { fake._tick('read', p); const enc = typeof ropts === 'string' ? ropts : ropts?.encoding; return enc ? n.data.toString(enc) : Buffer.from(n.data); },
      async stat() { fake._tick('fstat', p); return fake._stats(n); },
      async truncate(len = 0) { fake._tick('write', p); n.data = n.data.subarray(0, len); },
      async chmod(m) { fake.chmodCalls.push({ path: p, mode: m }); throw new Error('chmod is not allowed on a store file (create with the right mode instead)'); },
      async close() { if (closed) return; closed = true; fake._tick('close', p); },
    };
  }
}
