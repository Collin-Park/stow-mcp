// Group "helper": checker v1.5, NODE_OPTIONS guard (spec S180). Written from review finding SC-1 (supply-chain):
// the flag list was bypassed by quoting ("--import"), underscores (--tls_keylog), and flags that were not on the list
// (--inspect-brk, --experimental_loader). Decision of the orchestrator: connect and run refuse ANY non-empty NODE_OPTIONS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkEnvironment } from '../../src/env.mjs';
import { main } from '../../src/cli.mjs';
import { FakeClock } from './support/clock.mjs';
import { FakeTls } from './support/sockets.mjs';
import { makeDeps, plantPairing, LINUX_STORE_ROOT } from './support/misc.mjs';
import { makeRecord } from './support/util.mjs';
import { within } from './support/review.mjs';

const check = (value) => checkEnvironment({ env: value === undefined ? {} : { NODE_OPTIONS: value }, nodeVersion: '22.14.0' });

const REFUSED = [
  '"--import" pre.mjs',
  '"--require" pre.mjs',
  "'--require' pre.mjs",
  '--tls_keylog=/tmp/k.log',
  '--experimental_loader=loader.mjs',
  '--inspect-brk',
  '--inspect-wait',
  '--inspect_brk=9230',
  '--max-old-space-size=4096',
  '--no-warnings',
  '--tls-max-v1.2',
  '--title=-r',
  '\t--stack-trace-limit=100',
  'x',
];
for (const value of REFUSED) {
  test(`S180 NODE_OPTIONS=${JSON.stringify(value)} is refused: any non-empty value is`, () => {
    const r = check(value);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'risky_node_options');
    assert.equal(r.textId, 'env.risky_node_options');
    assert.equal(typeof r.params.flag, 'string');
    assert.ok(r.params.flag.length > 0, 'the text names what it found');
  });
}

for (const value of [undefined, '', ' ', '   ', '\t\n']) {
  test(`S180 NODE_OPTIONS=${JSON.stringify(value)} (unset, empty or blanks only) is accepted`, () => {
    assert.deepEqual(check(value), { ok: true });
  });
}

for (const cmd of [['connect'], ['run']]) {
  test(`S180 ${cmd[0]} with NODE_OPTIONS=--max-old-space-size=4096 exits 4 with a clear text and touches nothing`, async () => {
    const clock = new FakeClock();
    const w = makeDeps({ clock, tls: new FakeTls({ clock, behavior: { type: 'hang' } }), deps: { env: { NODE_OPTIONS: '--max-old-space-size=4096' } } });
    plantPairing(w.fs, makeRecord('env'), { root: LINUX_STORE_ROOT });
    w.fs.ops.length = 0;
    w.deps.stdin.end();
    const rc = await within(main(cmd, w.deps), 3000, `${cmd[0]} under NODE_OPTIONS`);
    assert.equal(rc, 4);
    const out = w.stdout.text() + w.stderr.text();
    assert.ok(out.includes('NODE_OPTIONS'), out);
    assert.ok(/unset/i.test(out), 'it says what to do');
    assert.equal(w.fs.ops.filter((o) => ['open', 'mkdir', 'rename', 'rm', 'writeFile'].includes(o.op)).length, 0);
  });
}
