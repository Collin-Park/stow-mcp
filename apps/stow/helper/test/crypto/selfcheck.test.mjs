// The checker checks itself: the reference module of Appendix B reproduces the shared vectors file, the DER checker
// accepts a conforming reference certificate and finds each deliberate defect, and the openssl judge works here.
// These tests do not touch src/, so they pass before any logic exists.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as ref from './support/ref.mjs';
import { vectors, bv } from './support/vec.mjs';
import { Prng } from './support/prng.mjs';
import { checkProfile, makeRefCert, refIdentity } from './support/der.mjs';
import { opensslJudge, haveOpenssl } from './support/judge.mjs';

test('selfcheck: Appendix B reference module reproduces all 35 vector sets', () => {
  assert.equal(vectors.sets.length, 35);
  for (const s of vectors.sets) {
    const i = Object.fromEntries(Object.entries(s.in).map(([k, v]) => [k, bv(v)]));
    const k = ref.K(i.s, i.fpH);
    const com = ref.commit(i.np);
    assert.equal(ref.commit(i.np).toString('hex'), s.out.commit, s.id);
    assert.equal(k.toString('hex'), s.out.K, s.id);
    assert.equal(ref.mac0(k, i.fpP, com).toString('hex'), s.out.mac0, s.id);
    assert.equal(ref.macP(k, i.fpP, i.fpH, i.nh, i.np).toString('hex'), s.out.macP, s.id);
    assert.equal(ref.macH(k, i.fpH, i.fpP, i.np, i.nh).toString('hex'), s.out.macH, s.id);
    assert.equal(ref.confirm(k, i.fpP, i.fpH, i.nh, i.np).toString('hex'), s.out.confirm, s.id);
    assert.equal(ref.codeP(k, i.fpP, i.fpH, i.nh, i.np), s.out.codeP, s.id);
  }
});

test('selfcheck: Appendix B reference enc/fp/qr reproduce the vector entries', () => {
  for (const e of vectors.enc) {
    const fields = e.fields.map(bv);
    if (e.throws) { assert.throws(() => ref.enc(...fields), RangeError, e.id); continue; }
    const out = ref.enc(...fields);
    if (e.hex !== undefined) assert.equal(out.toString('hex'), e.hex, e.id);
    else { assert.equal(out.length, e.length, e.id); assert.equal(ref.sha(out).toString('hex'), e.sha256, e.id); }
  }
  for (const e of vectors.qr) assert.equal(ref.qrPayload(bv(e.fpH), bv(e.s), e.ip, e.port), e.payload, e.id);
  for (const e of vectors.fp) assert.equal(ref.fp(bv(e.der)).toString('hex'), e.fp, e.id);
});

test('selfcheck: Appendix B spot values of the spec text (set 1 and set 2)', () => {
  const fpH = Buffer.alloc(32, 0x11), fpP = Buffer.alloc(32, 0x22), s = Buffer.alloc(16, 0x33), nh = Buffer.alloc(16, 0x44), np = Buffer.alloc(16, 0x55);
  const k = ref.K(s, fpH);
  assert.equal(k.toString('hex'), 'a2ebb4870391cb12cd95d33136fd5eb5f4d5b5f33e62ed585fc8f4da3c7a43e1');
  assert.equal(ref.codeP(k, fpP, fpH, nh, np), '770709');
  const nh2 = Buffer.concat([Buffer.alloc(14, 0x44), Buffer.from([0x00, 0xd1])]);
  assert.equal(ref.codeP(k, fpP, fpH, nh2, np), '000188');
});

test('selfcheck: certificate checker accepts conforming reference certificates and finds each deliberate defect', () => {
  const p = new Prng('selfcheck-cert');
  for (let i = 0; i < 50; i++) {
    const id = refIdentity((n) => p.bytes(n));
    assert.deepEqual(checkProfile(id.der, { commonName: id.cn }).problems, []);
    const x = new crypto.X509Certificate(id.der);
    assert.equal(x.verify(x.publicKey), true);
  }
  const mutants = {
    keyUsage: /Key Usage/, sigParams: /signature algorithm/, serialPad00: /serial/, ipSan: /SAN/, caTrue: /CA:FALSE/, noEku: /ExtKeyUsage/, bcNotCritical: /critical/,
  };
  for (const [m, re] of Object.entries(mutants)) {
    const serial = Buffer.alloc(16, 5);
    const c = makeRefCert({ seed: p.bytes(32), serial, cn: '0123456789abcdef', [m]: true });
    const got = checkProfile(c.der).problems.join(' | ');
    assert.match(got, re, m);
  }
  const late = makeRefCert({ seed: p.bytes(32), serial: Buffer.alloc(16, 5), cn: '0123456789abcdef', notAfter: '99991231235958Z' });
  assert.match(checkProfile(late.der).problems.join(), /notAfter/);
  const upper = makeRefCert({ seed: p.bytes(32), serial: Buffer.alloc(16, 5), cn: '0123456789ABCDEF' });
  assert.match(checkProfile(upper.der).problems.join(), /lower-case hex/);
});

test('selfcheck: openssl judge passes a conforming reference certificate and fails a Key Usage one', { skip: !haveOpenssl() }, () => {
  const p = new Prng('selfcheck-openssl');
  const good = refIdentity((n) => p.bytes(n));
  const j = opensslJudge(good.der);
  assert.deepEqual(j.problems, []);
  const bad = makeRefCert({ seed: p.bytes(32), serial: Buffer.alloc(16, 5), cn: '0123456789abcdef', keyUsage: true });
  assert.match(opensslJudge(bad.der).problems.join(), /Key Usage/);
  const wrongSig = makeRefCert({ seed: p.bytes(32), serial: Buffer.alloc(16, 5), cn: '0123456789abcdef', sigParams: true });
  assert.ok(opensslJudge(wrongSig.der).problems.length > 0);
});

import { nodeToNode, opensslClientToNodeServer, nodeClientToOpensslServer, forgedAnchorAttempt } from './support/tlsjudge.mjs';

function refId(p) { const id = refIdentity((n) => p.bytes(n)); return { certPem: id.pem, keyPem: id.keyPem, certDer: id.der, ...id }; }

test('selfcheck: the cross-stack TLS harness connects reference identities (Node/Node, openssl client, openssl server) and refuses a forged anchor', { skip: !haveOpenssl() }, async () => {
  const p = new Prng('selfcheck-tls');
  const a = refId(p), b = refId(p), c = refId(p);
  const nn = await nodeToNode(a, b);
  assert.equal(nn.protocol, 'TLSv1.3');
  assert.deepEqual(nn.serverPeer, b.der);
  assert.deepEqual(nn.clientPeer, a.der);
  assert.equal(nn.serverAuthorized, true);
  const oc = await opensslClientToNodeServer(a, b);
  assert.match(oc.openssl.out + oc.openssl.err, /Verification: OK|Verify return code: 0 \(ok\)/);
  assert.deepEqual(oc.seen.serverPeer, b.der);
  const os2 = await nodeClientToOpensslServer(a, b);
  assert.equal(os2.connected, true, os2.error + os2.log());
  assert.equal(os2.protocol, 'TLSv1.3');
  // the forged certificate copies anchor B's subject and serial but has another key
  const forged = makeRefCert({ seed: p.bytes(32), serial: Buffer.from(checkProfile(c.der).fields.serial), cn: b.cn });
  const bSerial = Buffer.from(checkProfile(b.der).fields.serial);
  const forged2 = makeRefCert({ seed: p.bytes(32), serial: bSerial, cn: b.cn });
  const seen = await forgedAnchorAttempt(a, b, forged2);
  assert.equal(seen.secureConnection, false);
  assert.ok(seen.clientError, 'the server reported a TLS client error');
  const ok = await forgedAnchorAttempt(a, b, { pem: b.pem, keyPem: b.keyPem });
  assert.equal(ok.secureConnection, true, 'the real anchor B is accepted by the same server');
  void forged;
});
