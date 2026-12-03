// S153 [host]: a pairing file that a concurrent `remove` unlinks while another process loads the store is simply gone (no ENOENT out of Store.open,
// no notice), and only ENOENT is meant: any other read error still stops the load (checker v1.4: reviewed and locked; the EACCES/EIO rows, the
// real-remove rows and the notices check are the maintainer's, so that "ignore every error" fails).
import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../../src/store.mjs';
import { makeRecord } from './support/util.mjs';

const baseDeps = (fs) => ({ fs, uid: process.getuid(), platform: 'linux', env: process.env, homedir: os.homedir(), clock: { now: () => Date.now(), setTimer: () => ({ cancel() {} }) }, randomBytes: (n) => Buffer.alloc(n, 3), spawn: async () => ({ code: 1 }) });

/** a file system that runs `race()` (default: unlink `victim`) right before the first call of `hook` ('lstat' or 'readFile') on it */
function racingFs(victim, hook, race = () => fsp.rm(victim, { force: true })) {
  let done = false;
  const wrap = (name) => async (target, ...rest) => {
    if (!done && name === hook && String(target) === victim) {
      done = true;
      await race();
    }
    return fsp[name](target, ...rest);
  };
  return new Proxy(fsp, { get: (t, p) => (p === 'lstat' || p === 'readFile') ? wrap(p) : t[p] });
}

for (const hook of ['lstat', 'readFile']) {
  test(`S153 a pairing file removed by another process before its ${hook} is skipped; the other pairing still loads`, async () => {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'stow-loadrace-'));
    try {
      const dir = path.join(tmp, 'stow-mcp');
      const first = await Store.open(baseDeps(fsp), { dir, create: true });
      const a = makeRecord('aaaa');
      const b = makeRecord('bbbb');
      await first.add(a);
      await first.add(b);
      const victim = path.join(dir, 'pairings', `${a.id}.json`);
      const store = await Store.open(baseDeps(racingFs(victim, hook)), { dir });
      assert.deepEqual(store.list().map((r) => r.id), [b.id]);
      assert.deepEqual(store.notices, [], 'a pairing that vanished is not a leftover: no notice');
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });
}

for (const hook of ['lstat', 'readFile']) {
  test(`S153 the other process is a real Store.remove (tombstone, then unlink) before the ${hook}: the pairing is skipped, stays removed, the other one loads, no notice`, async () => {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'stow-loadrace-'));
    try {
      const dir = path.join(tmp, 'stow-mcp');
      const first = await Store.open(baseDeps(fsp), { dir, create: true });
      const a = makeRecord('aaaa');
      const b = makeRecord('bbbb');
      await first.add(a);
      await first.add(b);
      const remover = await Store.open(baseDeps(fsp), { dir });
      const victim = path.join(dir, 'pairings', `${a.id}.json`);
      const store = await Store.open(baseDeps(racingFs(victim, hook, () => remover.remove(a.id))), { dir });
      assert.deepEqual(store.list().map((r) => r.id), [b.id]);
      assert.deepEqual(store.notices, []);
      await assert.rejects(fsp.lstat(victim), { code: 'ENOENT' });
      await fsp.lstat(path.join(dir, 'removed', a.id)); // the tombstone is still there
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true });
    }
  });
}

/** a file system whose `hook` call on `victim` fails with `code` (the file is NOT removed) */
function failingFs(victim, hook, code) {
  const wrap = (name) => async (target, ...rest) => {
    if (name === hook && String(target) === victim) throw Object.assign(new Error(`${code}: injected`), { code });
    return fsp[name](target, ...rest);
  };
  return new Proxy(fsp, { get: (t, p) => (p === 'lstat' || p === 'readFile') ? wrap(p) : t[p] });
}

for (const hook of ['lstat', 'readFile']) {
  for (const code of ['EACCES', 'EIO']) {
    test(`S153 a ${code} from the ${hook} of a pairing file is NOT swallowed: Store.open fails, so a pairing is never dropped silently for a reason other than a vanished file`, async () => {
      const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'stow-loadrace-'));
      try {
        const dir = path.join(tmp, 'stow-mcp');
        const first = await Store.open(baseDeps(fsp), { dir, create: true });
        const a = makeRecord('aaaa');
        await first.add(a);
        const victim = path.join(dir, 'pairings', `${a.id}.json`);
        await assert.rejects(Store.open(baseDeps(failingFs(victim, hook, code)), { dir }), (e) => e.code === code);
        await fsp.lstat(victim); // and the file is still on disk
      } finally {
        await fsp.rm(tmp, { recursive: true, force: true });
      }
    });
  }
}
