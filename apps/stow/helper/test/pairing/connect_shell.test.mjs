// runConnect with hand-written fakes of net and tls (support/fake_net.mjs): the shell's use of the pool, the 5 s timers,
// the one set of TLS options for the forward listener and the dialed reverse socket, the synchronous wrap in the `connect`
// callback (M39), the refusal of bad reverse addresses with no network call (S38), and what a socket receives (S30).
import test from 'node:test';
import assert from 'node:assert/strict';
import { runConnect, pairingTlsOptions } from '../../src/connect.mjs';
import { makeEnv } from './support/connect_env.mjs';
import { makeFakeNet, makeFakeTls, FakeRaw } from './support/fake_net.mjs';
import { ScriptedPhone } from './support/phone.mjs';
import { refIdentity } from '../crypto/support/der.mjs';
import { Prng } from '../crypto/support/prng.mjs';
import { encodeLine, decodeLine } from './support/wire.mjs';
import * as ref from '../crypto/support/ref.mjs';

async function boot(label, o = {}) {
  const fnet = makeFakeNet(), ftls = makeFakeTls();
  const env = makeEnv(label, { net: fnet, tls: ftls, ...o });
  const stopNo = env.autoNo();
  const p = runConnect(env.deps, { client: 'other' }).catch((e) => ({ threw: e }));
  try {
    await Promise.race([env.qrSeen, p.then((r) => { throw new Error(`ended early: ${r?.threw?.message ?? JSON.stringify(r)}\n${env.all()}`); })]);
    await env.until(() => fnet.servers.length > 0 && fnet.servers[0].listenArgs, 'the listener');
  } catch (e) { stopNo(); env.cleanup(); throw e; }
  const pp = new Prng(`${label}/phone`);
  const id = refIdentity((n) => pp.bytes(n));
  const phone = new ScriptedPhone({ der: id.der, random: (n) => pp.bytes(n), name: 'Test Phone', port: 50555 });
  phone.scan(env.qrPayload());
  const parsed = phone.qr;
  // the helper's own certificate is the one the QR names: the double treats the pin as passed
  phone.fpHseen = parsed.fpH;
  return { env, fnet, ftls, p, phone, id, stopNo, server: fnet.servers[0] };
}
const tick = () => new Promise((r) => setTimeout(r, 15));
const lines = (t) => t.lines().map(decodeLine);

test('S34 S29 runConnect: the listener is made for ONE address and the fixed port; accepted sockets are wrapped one by one with the same pairing options', async () => {
  const b = await boot('shell-listen');
  try {
    assert.equal(b.server.listenArgs.host, '192.168.1.23');
    assert.ok(b.server.listenArgs.port === 49517);
    for (let i = 0; i < 3; i++) b.server.accept(new FakeRaw(`10.0.0.${i + 1}`));
    await tick();
    assert.equal(b.ftls.sockets.length, 3);
    const sc = b.ftls.contexts[0];
    assert.equal(b.ftls.contexts.length, 1);
    assert.equal(sc.o.minVersion, 'TLSv1.3'); assert.equal(sc.o.maxVersion, 'TLSv1.3');
    for (const s of b.ftls.sockets) assert.deepStrictEqual(s.opts, pairingTlsOptions(sc));
  } finally { b.stopNo(); b.env.cleanup(); }
});

test('S29 runConnect: a third socket from one source destroys the oldest of that source; a ninth socket with the pool full destroys the oldest of the source with the most; a socket with no TLS at 5 s is destroyed', async () => {
  const b = await boot('shell-pool');
  try {
    const raws = [];
    const add = (addr) => { const r = new FakeRaw(addr); raws.push(r); b.server.accept(r); return r; };
    const r1 = add('10.0.0.1'), r2 = add('10.0.0.1'); await tick();
    assert.equal(r1.destroyed, false);
    const r3 = add('10.0.0.1'); await tick();
    assert.equal(r1.destroyed, true, 'the oldest of the same source is destroyed');
    assert.equal(r2.destroyed, false); assert.equal(r3.destroyed, false);
    for (const a of ['10.0.0.2', '10.0.0.3', '10.0.0.4', '10.0.0.5', '10.0.0.6', '10.0.0.7']) add(a);
    await tick();
    assert.equal(raws.filter((r) => !r.destroyed).length, 8, 'a full pool of 8');
    const r10 = add('10.0.0.9'); await tick();
    assert.equal(r2.destroyed, true, 'pool full: the oldest socket of the source that holds the most (10.0.0.1 holds 2)');
    assert.equal(r10.destroyed, false);
    b.env.clock.advance(5000); await tick();
    assert.ok(raws.every((r) => r.destroyed), 'every socket that finished no TLS is destroyed at 5 s');
    // the slot is free again: a new socket from the same source is admitted and nothing else is destroyed
    const fresh = add('10.0.0.1'); const other = add('10.0.0.2'); await tick();
    assert.equal(fresh.destroyed, false); assert.equal(other.destroyed, false);
  } finally { b.stopNo(); b.env.cleanup(); }
});

test('S30 S9 runConnect (fake TLS): nothing is written to a peer before a valid hello; a bad mac0, no certificate or another ALPN gets the socket destroyed with nothing written; a valid hello gets exactly one line, the challenge', async () => {
  const b = await boot('shell-s30');
  try {
    const mk = () => { const raw = new FakeRaw('10.0.0.5'); b.server.accept(raw); return b.ftls.sockets.at(-1); };
    // no certificate
    let s = mk(); s.up({ der: null }); await tick();
    assert.equal(s.destroyed, true); assert.equal(s.written.length, 0);
    // another ALPN
    s = mk(); s.up({ der: b.id.der, alpn: false }); await tick();
    assert.equal(s.destroyed, true); assert.equal(s.written.length, 0);
    // bad mac0
    s = mk(); s.up({ der: b.id.der }); await tick();
    assert.equal(s.written.length, 0, 'nothing is written when TLS comes up');
    const hello = b.phone.helloFrame();
    s.feed(encodeLine({ ...hello, mac0: Buffer.alloc(32, 9) })); await tick();
    assert.equal(s.written.length, 0); assert.equal(s.destroyed, true);
    // valid hello
    s = mk(); s.up({ der: b.id.der }); await tick();
    s.feed(encodeLine(hello)); await tick();
    const got = lines(s);
    assert.equal(got.length, 1);
    assert.equal(got[0].t, 'challenge');
    assert.equal(got[0].v, 1);
    assert.equal(got[0].nh.length, 16);
    // a line over 4096 bytes before hello closes the socket
    s = mk(); s.up({ der: b.id.der }); await tick();
    s.feed(`${'x'.repeat(4200)}\n`); await tick();
    assert.equal(s.destroyed, true); assert.equal(s.written.length, 0);
  } finally { b.stopNo(); b.env.cleanup(); }
});

test('S38 runConnect: after P the forward listener is closed; a public address, an address outside the interface subnet and the helper\'s own address are refused with NO network call', async () => {
  const b = await boot('shell-rev-refuse');
  try {
    b.env.stdin.push('p\n');
    await b.env.until(() => b.server.closed, 'the listener closes after P');
    for (const bad of ['8.8.8.8:49517', '192.168.9.9:49517', '192.168.1.23:49517', '10.1.2.3:49517', 'nonsense', '192.168.1.40:80']) {
      const before = b.env.text().length;
      b.env.stdin.push(`${bad}\n`);
      await b.env.until(() => b.env.text().length > before, `an answer to ${bad}`);
      await tick();
      assert.equal(b.fnet.connects.length, 0, `no connect for ${bad}`);
    }
  } finally { b.stopNo(); b.env.cleanup(); }
});

test('S38 M39 runConnect: a valid reverse address dials TCP (host and port), wraps the dialed socket with the SAME options value as the forward listener synchronously in the connect callback, writes nothing first, and a valid hello on it gets the challenge', async () => {
  const b = await boot('shell-rev-ok');
  try {
    // one forward socket first, to compare option values
    b.server.accept(new FakeRaw('10.0.0.1')); await tick();
    const forwardOpts = b.ftls.sockets[0].opts;
    b.env.stdin.push('p\n');
    await b.env.until(() => b.server.closed, 'the listener closes after P');
    await tick();
    b.env.stdin.push('192.168.1.40:50000\n');
    await b.env.until(() => b.fnet.connects.length === 1, 'the TCP dial');
    assert.equal(b.fnet.connects[0].host, '192.168.1.40');
    assert.equal(b.fnet.connects[0].port, 50000);
    const raw = b.fnet.connects[0].raw;
    const before = b.ftls.sockets.length;
    raw.emit('connect');
    assert.equal(b.ftls.sockets.length, before + 1, 'the TLS socket is made synchronously inside the connect callback (before any other work)');
    const dialed = b.ftls.sockets.at(-1);
    assert.deepStrictEqual(dialed.opts, forwardOpts, 'the dialed socket uses the same pairingTlsOptions value');
    assert.equal(dialed.raw, raw);
    dialed.up({ der: b.id.der }); await tick();
    assert.equal(dialed.written.length, 0, 'the helper sends nothing of its own after the handshake');
    dialed.feed(encodeLine(b.phone.helloFrame())); await tick();
    const got = lines(dialed);
    assert.equal(got.length, 1);
    assert.equal(got[0].t, 'challenge');
  } finally { b.stopNo(); b.env.cleanup(); }
});

test('S38 runConnect: a TCP refusal on the reverse dial leaves the helper listening for another try (P again asks for the address); Ctrl-C then ends it with a non-zero exit and no timer left', async () => {
  const b = await boot('shell-rev-fail');
  try {
    b.env.stdin.push('p\n');
    await b.env.until(() => b.server.closed, 'P');
    b.env.stdin.push('192.168.1.40:50000\n');
    await b.env.until(() => b.fnet.connects.length === 1, 'dial');
    const raw = b.fnet.connects[0].raw;
    raw.emit('error', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    await tick();
    const mark = b.env.text().length;
    b.env.stdin.push('p\n');
    await b.env.until(() => b.env.text().length > mark, 'the address is asked again');
    b.env.sigint();
    const r = await b.p;
    assert.notEqual(r, 0);
    assert.equal(b.env.clock.pending(), 0);
  } finally { b.stopNo(); b.env.cleanup(); }
});
