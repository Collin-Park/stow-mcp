// Child process of store_race.test.mjs: the REAL Store on the REAL file system, in its own process.
// Started by the test with arguments; started by `node --test` without arguments it does nothing.
import fsp from 'node:fs/promises';
import os from 'node:os';
import { randomBytes } from 'node:crypto';

if (process.argv[2]) {
  const { Store } = await import('../../../src/store.mjs');
  const { makeRecord } = await import('../support/util.mjs');
  const [mode, dir, a, b, c] = process.argv.slice(2);
  const deps = {
    fs: fsp, uid: process.getuid(), platform: 'linux', env: process.env, homedir: os.homedir(), cwd: process.cwd(), hostname: 'h',
    clock: { now: () => Date.now(), setTimer: (ms, cb) => { const t = setTimeout(cb, ms); return { cancel: () => clearTimeout(t) }; } },
    randomBytes: (n) => randomBytes(n), spawn: async () => ({ code: 1, stdout: '', stderr: '' }),
  };
  const out = (s) => process.stdout.write(`${s}\n`);
  try {
    if (mode === 'update') {
      const store = await Store.open(deps, { dir });
      const count = Number(b);
      for (let i = 0; i < count; i++) {
        try { await store.update(a, c === 'port' ? { port: 1024 + i } : { host: `10.0.${i % 250}.${(i * 7) % 250}` }); } catch (e) { out(`stop ${e.code ?? e.message}`); process.exit(0); }
      }
      out('done');
    } else if (mode === 'remove') {
      const store = await Store.open(deps, { dir });
      await new Promise((r) => setTimeout(r, Number(b)));
      await store.remove(a);
      out('removed');
    } else if (mode === 'read') {
      let torn = 0; let reads = 0;
      for (let i = 0; i < Number(b); i++) {
        let text;
        try { text = await fsp.readFile(`${dir}/pairings/${a}.json`, 'utf8'); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
        reads += 1;
        try { const j = JSON.parse(text); if (j.version !== 1 || j.pairing?.id !== a || typeof j.pairing.keyPem !== 'string') torn += 1; } catch { torn += 1; }
        await new Promise((r) => setImmediate(r));
      }
      out(`reads ${reads} torn ${torn}`);
    } else if (mode === 'add') {
      const store = await Store.open(deps, { dir, create: true });
      for (let i = 0; i < Number(b); i++) await store.add(makeRecord(`${a}-${i}`));
      out('added');
    } else if (mode === 'open') {
      const store = await Store.open(deps, { dir, create: true });
      out(`opened ${store.list().length}`);
    }
  } catch (e) {
    out(`error ${e.code ?? e.message}`);
    process.exit(2);
  }
}
