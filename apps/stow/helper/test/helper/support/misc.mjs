// Small fakes: stdin queue, output capture, spawn, net, signals, deps factory.
import { FakeClock } from './clock.mjs';
import { FakeFs } from './fs.mjs';
import { FakeTls } from './sockets.mjs';
import { seededBytes } from './util.mjs';

export class StdinQueue {
  constructor() { this._q = []; this._waiters = []; this._ended = false; }
  push(data) {
    const chunk = typeof data === 'string' ? Buffer.from(data) : Buffer.from(data);
    if (this._waiters.length) this._waiters.shift()({ value: chunk, done: false }); else this._q.push(chunk);
  }
  end() { this._ended = true; while (this._waiters.length) this._waiters.shift()({ value: undefined, done: true }); }
  [Symbol.asyncIterator]() {
    return { next: () => {
      if (this._q.length) return Promise.resolve({ value: this._q.shift(), done: false });
      if (this._ended) return Promise.resolve({ value: undefined, done: true });
      return new Promise((r) => this._waiters.push(r));
    }, return: () => { this._ended = true; return Promise.resolve({ value: undefined, done: true }); } };
  }
}

export class Capture {
  constructor(extra = {}) { this.chunks = []; Object.assign(this, extra); }
  write(chunk) { this.chunks.push(Buffer.isBuffer(chunk) ? Buffer.from(chunk) : Buffer.from(String(chunk))); return true; }
  bytes() { return Buffer.concat(this.chunks); }
  text() { return this.bytes().toString('utf8'); }
  lines() { return this.text().split('\n').filter((l) => l.length > 0); }
  json() { return this.lines().map((l) => JSON.parse(l)); }
  clear() { this.chunks = []; }
}

export class FakeSpawn {
  constructor() { this.calls = []; this.results = []; this.fn = this.fn.bind(this); }
  async fn(file, args, opts) {
    this.calls.push({ file, args: [...args], opts });
    return this.results.shift() ?? { code: 0, stdout: '', stderr: '' };
  }
}

export class FakeNet {
  constructor() {
    this.interfaces = {};
    this.route = null;
    this.servers = [];
    this.connects = [];
    this.networkInterfaces = () => this.interfaces;
    this.routeAddress = async () => this.route;
    this.createServer = (...a) => { this.servers.push(a); throw new Error('FakeNet.createServer is not scripted in this test'); };
    this.connect = (...a) => { this.connects.push(a); throw new Error('FakeNet.connect is not scripted in this test'); };
  }
}

export const TOOL_FIXTURE = Object.freeze({
  tools: [
    { name: 'list_dir', description: 'List a folder.', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
    { name: 'stat', title: 'Stat', description: 'Show one entry.', inputSchema: { type: 'object', properties: { path: { type: 'string' } } }, annotations: { readOnlyHint: true } },
    { name: 'read_text', description: 'Read a file.', inputSchema: { type: 'object', properties: {} }, outputSchema: { type: 'object' } },
  ],
});

export const LINUX_STORE_ROOT = '/home/u/.local/state/stow-mcp';
export const COPY_SCRIPT = `${LINUX_STORE_ROOT}/app/0.1.0/bin/stow-mcp.mjs`;

export const INSTALL_LINES = Object.freeze({
  name: 'stow-mcp', version: '0.1.0',
  lines: ['cd ~', 'npx stow-mcp@0.1.0 connect'],
  confirmLine: 'npx must say it will install stow-mcp@0.1.0. If it shows any other name, answer n.',
  windowsCmdNote: 'cd /d %USERPROFILE%',
  helpLine: 'npx --registry=https://registry.npmjs.org/ stow-mcp@0.1.0 connect',
});

/** Every property of Deps (api-link-v1 6.1), all fakes, no real time. */
export function makeDeps(o = {}) {
  const clock = o.clock ?? new FakeClock();
  const fs = o.fs ?? new FakeFs({ now: () => clock.now() });
  const stdout = new Capture({ isTTY: true, columns: 120, rows: 50 });
  const stderr = new Capture({ isTTY: true });
  let counter = 0;
  const spawn = o.spawn ?? new FakeSpawn();
  const tls = o.tls ?? new FakeTls({ clock, behavior: { type: 'hang' } });
  const net = o.net ?? new FakeNet();
  const signals = [];
  const deps = {
    stdin: new StdinQueue(), stdout, stderr, isTTY: true,
    env: {}, cwd: '/work', homedir: '/home/u', platform: 'linux',
    clock, randomBytes: (n) => seededBytes(`rb/${counter++}`, n),
    net, tls, fs, spawn: spawn.fn ?? spawn,
    hostname: 'laptop', execPath: '/usr/local/bin/node', scriptPath: COPY_SCRIPT,
    nodeVersion: '22.14.0', uid: 1000, packageRoot: '/pkg',
    installLines: INSTALL_LINES, toolsJson: structuredClone(TOOL_FIXTURE),
    onSignal: (sig, cb) => { const e = { sig, cb }; signals.push(e); return () => { e.off = true; }; },
    ...o.deps,
  };
  return { deps, clock, fs, tls, net, spawn, stdout, stderr, signals };
}

// ---- store planting helpers ----
export const ROOT = '/data/stow-mcp';

export function newStoreWorld(o = {}) {
  const w = makeDeps(o);
  w.fs.mkdirp('/data', { mode: 0o755, uid: 0 });
  return w;
}

/** Plant a store folder the way a correct helper leaves it. */
export function plantRoot(fs, root = ROOT) {
  fs.mkdirp(root, { mode: 0o700 });
  fs.mkdirp(`${root}/pairings`, { mode: 0o700 });
  fs.mkdirp(`${root}/removed`, { mode: 0o700 });
}
export function plantPairing(fs, record, { root = ROOT, mode = 0o600, uid } = {}) {
  plantRoot(fs, root);
  fs.put(`${root}/pairings/${record.id}.json`, JSON.stringify({ version: 1, pairing: record }), { mode, ...(uid === undefined ? {} : { uid }) });
}
export function plantTombstone(fs, id, { root = ROOT } = {}) {
  plantRoot(fs, root);
  fs.put(`${root}/removed/${id}`, '', { mode: 0o600 });
}
export function plantTemp(fs, id, hex, content, { root = ROOT, mtimeMs } = {}) {
  plantRoot(fs, root);
  fs.put(`${root}/pairings/${id}.json.${hex}.tmp`, content, { mode: 0o600, ...(mtimeMs === undefined ? {} : { mtimeMs }) });
}

// ---- duck-typed store for dial / session tests ----
import { StowError as _StowError } from '../../../src/errors.mjs';
export class FakeStore {
  constructor(records = []) { this.records = records; this.updates = []; this.throwUnknown = false; }
  list() { return structuredClone(this.records); }
  async update(id, patch) {
    this.updates.push({ id, patch: { ...patch } });
    if (this.throwUnknown) throw new _StowError('unknown_id');
  }
}
