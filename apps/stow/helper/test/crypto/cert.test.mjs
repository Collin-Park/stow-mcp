// S3, S8, S114 for src/cert.mjs: the certificate profile of spec 2.2, the random draws, and mutual TLS across stacks.
// External judges: openssl (x509, verify, asn1parse, s_client, s_server) and Node's X509Certificate; a strict DER reader of the checker.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { generateIdentity } from '../../src/cert.mjs';
import { checkProfile, keyFromSeed, makeRefCert, OID } from './support/der.mjs';
import { opensslJudge, haveOpenssl } from './support/judge.mjs';
import { nodeToNode, opensslClientToNodeServer, nodeClientToOpensslServer, forgedAnchorAttempt } from './support/tlsjudge.mjs';
import { Prng, seedFor } from './support/prng.mjs';
import * as ref from './support/ref.mjs';

const P256_N = BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551');

/** randomBytes that serves scripted draws in order and records every call. */
function scripted(draws) {
  const calls = [];
  const fn = (n) => {
    calls.push(n);
    const d = draws[calls.length - 1];
    if (!d) throw new Error(`unexpected extra randomBytes(${n}) call number ${calls.length}`);
    assert.equal(d.length, n, `draw ${calls.length} has ${d.length} bytes but randomBytes(${n}) was asked`);
    return new Uint8Array(d);
  };
  fn.calls = calls;
  return fn;
}
const draws = (seed32, serial16, cn8) => [Buffer.from(seed32), Buffer.from(serial16), Buffer.from(cn8)];
const pemBody = (pem, label) => Buffer.from(pem.replace(new RegExp(`-----(BEGIN|END) ${label}-----`, 'g'), '').replace(/\s+/g, ''), 'base64');

test('S8 cert: generateIdentity draws randomBytes(32), randomBytes(16), randomBytes(8), in this order and nothing else', () => {
  const p = new Prng(seedFor('cert-draws'));
  const rb = scripted(draws(p.bytes(32), p.bytes(16), p.bytes(8)));
  generateIdentity({ randomBytes: rb });
  assert.deepEqual(rb.calls, [32, 16, 8]);
});

test('S3 cert: the result has Buffer DER, PEM certificate, PKCS#8 PEM key, fp = SHA-256 of the DER and a 16-hex commonName', () => {
  const p = new Prng(seedFor('cert-shape'));
  const cn8 = p.bytes(8);
  const id = generateIdentity({ randomBytes: scripted(draws(p.bytes(32), p.bytes(16), cn8)) });
  assert.ok(Buffer.isBuffer(id.certDer));
  assert.ok(Buffer.isBuffer(id.fp));
  assert.equal(id.fp.length, 32);
  assert.deepEqual(id.fp, ref.fp(id.certDer));
  assert.equal(id.commonName, cn8.toString('hex'), 'the CN is the lower-case hex of the third draw');
  assert.match(id.commonName, /^[0-9a-f]{16}$/);
  assert.match(id.certPem, /^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\r?\n?$/);
  assert.deepEqual(pemBody(id.certPem, 'CERTIFICATE'), id.certDer);
  assert.match(id.keyPem, /^-----BEGIN PRIVATE KEY-----\r?\n/);
  assert.doesNotMatch(id.keyPem, /BEGIN EC PRIVATE KEY/);
  const key = crypto.createPrivateKey(id.keyPem);
  assert.equal(key.asymmetricKeyType, 'ec');
  assert.equal(key.asymmetricKeyDetails.namedCurve, 'prime256v1');
});

test('S3 cert: the certificate conforms to the profile of spec 2.2, byte by byte (strict DER reader)', () => {
  const p = new Prng(seedFor('cert-profile'));
  for (let i = 0; i < 20; i++) {
    const id = generateIdentity({ randomBytes: (n) => p.bytes(n) });
    const { problems, fields } = checkProfile(id.certDer, { commonName: id.commonName });
    assert.deepEqual(problems, []);
    assert.equal(fields.serial.length, 16);
    assert.ok(fields.serial[0] >= 0x01 && fields.serial[0] <= 0x7f);
  }
});

test('S3 cert: Node X509Certificate reads it: self-signed and verifies, CA:FALSE, no key usage, dates 2000-01-01 .. 9999-12-31, SAN <cn>.local', () => {
  const p = new Prng(seedFor('cert-node'));
  const id = generateIdentity({ randomBytes: (n) => p.bytes(n) });
  const x = new crypto.X509Certificate(id.certDer);
  assert.equal(x.subject, `CN=${id.commonName}`);
  assert.equal(x.issuer, `CN=${id.commonName}`);
  assert.equal(x.ca, false);
  // Node's `keyUsage` lists the EXTENDED key usage OIDs: serverAuth and clientAuth, and nothing else
  assert.deepEqual([...x.keyUsage].sort(), ['1.3.6.1.5.5.7.3.1', '1.3.6.1.5.5.7.3.2']);
  assert.equal(x.subjectAltName, `DNS:${id.commonName}.local`);
  assert.equal(x.validFrom, 'Jan  1 00:00:00 2000 GMT');
  assert.equal(x.validTo, 'Dec 31 23:59:59 9999 GMT');
  assert.equal(x.verify(x.publicKey), true);
  assert.equal(x.checkIssued(x), true);
  assert.equal(x.fingerprint256.replace(/:/g, '').toLowerCase(), id.fp.toString('hex'));
  assert.deepEqual(x.raw, id.certDer);
  const priv = crypto.createPrivateKey(id.keyPem);
  assert.equal(x.checkPrivateKey(priv), true, 'the key in keyPem belongs to the certificate');
});

test('S3 cert: key derivation d = (seed as big-endian integer mod (n-1)) + 1, also for constant 0x00 and 0xFF seeds and around n', () => {
  const nBytes = (v) => Buffer.from(v.toString(16).padStart(64, '0'), 'hex');
  const seeds = [Buffer.alloc(32, 0x00), Buffer.alloc(32, 0xff), nBytes(P256_N - 2n), nBytes(P256_N - 1n), nBytes(P256_N), nBytes(P256_N + 1n), Buffer.concat([Buffer.alloc(31), Buffer.from([1])])];
  for (const seed of seeds) {
    const p = new Prng(`cert-key-${seed.toString('hex').slice(0, 8)}`);
    const id = generateIdentity({ randomBytes: scripted(draws(seed, p.bytes(16), p.bytes(8))) });
    const expectedD = (BigInt('0x' + seed.toString('hex')) % (P256_N - 1n)) + 1n;
    const want = keyFromSeed(seed);
    assert.equal(want.d, expectedD);
    const jwk = crypto.createPrivateKey(id.keyPem).export({ format: 'jwk' });
    assert.equal(Buffer.from(jwk.d, 'base64url').toString('hex'), want.dBuf.toString('hex'), `private scalar for seed ${seed.toString('hex').slice(0, 16)}`);
    const x = new crypto.X509Certificate(id.certDer);
    const spki = x.publicKey.export({ format: 'der', type: 'spki' });
    assert.deepEqual(spki.subarray(spki.length - 65), want.pub, 'the public key in the certificate is d times G');
  }
});

test('S3 S14 cert: serial = 16 draw bytes with byte 0 replaced by 1 + (b0 % 127); a draw starting with 0x00 never gives a 0x00 first byte', () => {
  const p = new Prng(seedFor('cert-serial'));
  const cases = [0x00, 0x01, 0x02, 0x7e, 0x7f, 0x80, 0x81, 0xfd, 0xfe, 0xff];
  for (const b0 of cases) {
    const serial = Buffer.concat([Buffer.from([b0]), p.bytes(15)]);
    const id = generateIdentity({ randomBytes: scripted(draws(p.bytes(32), serial, p.bytes(8))) });
    const got = checkProfile(id.certDer).fields.serial;
    assert.equal(got.length, 16, `b0=${b0}`);
    assert.equal(got[0], 1 + (b0 % 127), `first serial byte for b0=${b0}`);
    assert.deepEqual(got.subarray(1), serial.subarray(1), 'the other 15 bytes are the draw');
    assert.ok(got[0] >= 1 && got[0] <= 0x7f);
  }
});

test('S3 cert: the part to be signed is a function of the three draws only; the signature verifies; two seeds give two keys and two CNs', () => {
  const p = new Prng(seedFor('cert-determinism'));
  const d = draws(p.bytes(32), p.bytes(16), p.bytes(8));
  const a = generateIdentity({ randomBytes: scripted(d) });
  const b = generateIdentity({ randomBytes: scripted(d) });
  assert.deepEqual(checkProfile(a.certDer).fields.tbsRaw, checkProfile(b.certDer).fields.tbsRaw);
  assert.equal(a.commonName, b.commonName);
  assert.equal(a.keyPem, b.keyPem);
  const c = generateIdentity({ randomBytes: scripted(draws(p.bytes(32), p.bytes(16), p.bytes(8))) });
  assert.notEqual(c.commonName, a.commonName);
  assert.notDeepEqual(c.fp, a.fp);
  assert.notEqual(c.keyPem, a.keyPem);
});

test('S3 cert: openssl judges it (x509 text, verify -CAfile self self, verify -attime 5 years before and after now, client and server purpose, no NULL parameter)', { skip: !haveOpenssl() }, () => {
  const p = new Prng(seedFor('cert-openssl'));
  for (let i = 0; i < 3; i++) {
    const id = generateIdentity({ randomBytes: (n) => p.bytes(n) });
    const { problems } = opensslJudge(id.certDer);
    assert.deepEqual(problems, []);
  }
});

test('S3 cert: mutual TLS 1.3 between two generated identities (Node to Node, pinned in both directions)', async () => {
  const p = new Prng(seedFor('cert-mtls'));
  const a = generateIdentity({ randomBytes: (n) => p.bytes(n) });
  const b = generateIdentity({ randomBytes: (n) => p.bytes(n) });
  const seen = await nodeToNode(a, b);
  assert.equal(seen.protocol, 'TLSv1.3');
  assert.equal(seen.serverAuthorized, true);
  assert.deepEqual(seen.serverPeer, b.certDer);
  assert.deepEqual(seen.clientPeer, a.certDer);
  assert.equal(seen.data, 'ping');
});

test('S3 cert: mutual TLS 1.3 across stacks: openssl s_client with a generated client certificate against a Node server', { skip: !haveOpenssl() }, async () => {
  const p = new Prng(seedFor('cert-mtls-openssl-client'));
  const a = generateIdentity({ randomBytes: (n) => p.bytes(n) });
  const b = generateIdentity({ randomBytes: (n) => p.bytes(n) });
  const r = await opensslClientToNodeServer(a, b);
  assert.match(r.openssl.out + r.openssl.err, /Verification: OK|Verify return code: 0 \(ok\)/);
  assert.deepEqual(r.seen.serverPeer, b.certDer);
  assert.equal(r.seen.authorized, true);
});

test('S3 cert: mutual TLS 1.3 across stacks: a Node client with a generated certificate against openssl s_server that requires and verifies it', { skip: !haveOpenssl() }, async () => {
  const p = new Prng(seedFor('cert-mtls-openssl-server'));
  const a = generateIdentity({ randomBytes: (n) => p.bytes(n) });
  const b = generateIdentity({ randomBytes: (n) => p.bytes(n) });
  const r = await nodeClientToOpensslServer(a, b);
  assert.equal(r.connected, true, `${r.error}\n${r.log()}`);
  assert.equal(r.protocol, 'TLSv1.3');
  assert.deepEqual(r.peer, a.certDer);
});

test('S3 cert: with two trusted anchors of different random CN, a certificate that copies one anchor\'s subject and serial with another key is refused inside the handshake', async () => {
  const p = new Prng(seedFor('cert-two-anchors'));
  const a = generateIdentity({ randomBytes: (n) => p.bytes(n) });
  const b = generateIdentity({ randomBytes: (n) => p.bytes(n) });
  assert.notEqual(a.commonName, b.commonName, 'two anchors never share a subject');
  const bFields = checkProfile(b.certDer).fields;
  const forged = makeRefCert({ seed: p.bytes(32), serial: bFields.serial, cn: b.commonName });
  assert.equal(new crypto.X509Certificate(forged.der).subject, new crypto.X509Certificate(b.certDer).subject);
  const refused = await forgedAnchorAttempt(a, b, forged);
  assert.equal(refused.secureConnection, false);
  assert.ok(refused.clientError, 'the server saw a TLS client error');
  const accepted = await forgedAnchorAttempt(a, b, { pem: b.certPem, keyPem: b.keyPem });
  assert.equal(accepted.secureConnection, true, 'the genuine anchor passes the same server');
});
