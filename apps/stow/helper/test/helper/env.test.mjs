// Group "helper": environment hygiene (api-link-v1 6.8, spec 4.7). Rule S13, S94 (node version).
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkEnvironment, RISKY_NODE_OPTIONS, MIN_NODE_VERSION } from '../../src/env.mjs';

const ok = (env, nodeVersion = '22.14.0') => checkEnvironment({ env, nodeVersion });

test('S13 the risky flag list is the list of spec 4.7', () => {
  assert.deepEqual([...RISKY_NODE_OPTIONS].sort(), ['--experimental-loader', '--import', '--inspect', '--loader', '--openssl-config', '--require', '--tls-keylog', '-r'].sort());
  assert.equal(MIN_NODE_VERSION, '22.0.0', 'S203: the lowest 22.x on which the whole helper suite passes (measured 2026-12-01 on 22.0.0, 22.4.1 and 22.12.0)');
});

const RISKY = [
  ['--require ./evil.js', '--require'],
  ['--require=./evil.js', '--require'],
  ['-r ./evil.js', '-r'],
  ['--import data:text/javascript,1', '--import'],
  ['--import=./x.mjs', '--import'],
  ['--loader ./l.mjs', '--loader'],
  ['--experimental-loader=./l.mjs', '--experimental-loader'],
  ['--tls-keylog=/tmp/keys.log', '--tls-keylog'],
  ['--inspect', '--inspect'],
  ['--inspect=0.0.0.0:9229', '--inspect'],
  ['--openssl-config=/tmp/o.cnf', '--openssl-config'],
  ['--max-old-space-size=4096 --require ./x.js', '--require'],
  ['--max-old-space-size=4096   -r   ./x.js --no-warnings', '-r'],
];
for (const [value, flag] of RISKY) {
  test(`S13 NODE_OPTIONS="${value}" is refused with the fixed text id and the flag`, () => {
    const r = ok({ NODE_OPTIONS: value });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'risky_node_options');
    assert.equal(r.textId, 'env.risky_node_options');
    assert.equal(typeof r.params.flag, 'string');
    assert.ok(r.params.flag.includes(flag), `params.flag ${r.params.flag} should name ${flag}`);
  });
}

// v1.5 (S180): any non-empty NODE_OPTIONS is refused (the flag list was bypassed by quotes, underscores and unlisted flags).
const FINE = [undefined, '', '   '];
for (const value of FINE) {
  test(`S13 NODE_OPTIONS=${JSON.stringify(value)} is accepted`, () => {
    assert.deepEqual(ok(value === undefined ? {} : { NODE_OPTIONS: value }), { ok: true });
  });
}

test('S13 the TLS and proxy variables are NOT refused (they must simply have no effect)', () => {
  assert.deepEqual(ok({
    NODE_TLS_REJECT_UNAUTHORIZED: '0', NODE_EXTRA_CA_CERTS: '/tmp/rogue.pem', HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9',
  }), { ok: true });
});

const OLD = ['21.99.99', '21.9.9', '20.19.0', '18.20.4', '9.0.0', '0.0.1'];
for (const v of OLD) {
  test(`S94 Node ${v} is too old`, () => {
    const r = ok({}, v);
    assert.equal(r.ok, false);
    assert.equal(r.code, 'node_too_old');
    assert.equal(r.textId, 'env.node_too_old');
    assert.deepEqual(r.params, { have: v, need: '22.0.0' });
  });
}
for (const v of ['22.0.0', '22.0.1', '22.4.1', '22.9.0', '22.12.0', '22.13.9', '22.14.0', '22.14.1', '22.15.0', '22.100.0', '23.0.0', '24.7.0', '100.0.0']) {
  test(`S94 Node ${v} is accepted (numeric compare, not string compare)`, () => {
    assert.deepEqual(ok({}, v), { ok: true });
  });
}
