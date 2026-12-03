// S14 and S114: 20,000 generated certificates, each read by three parsers, none with a Key Usage extension.
// Parsers: the checker's strict DER reader, Node X509Certificate (OpenSSL), and openssl (one bulk parse of all, a full judge of a seeded sample).
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { generateIdentity } from '../../src/cert.mjs';
import { checkProfile } from './support/der.mjs';
import { opensslJudge, opensslCountCerts, haveOpenssl } from './support/judge.mjs';
import { Prng, seedFor } from './support/prng.mjs';

const COUNT = Number(process.env.STOW_S14_COUNT ?? 20000);
const KU = Buffer.from('0603551d0f', 'hex');

test(`S14 S114 cert property: ${COUNT} generated certificates, every one parses (DER reader, Node, openssl), has a first serial byte 0x01..0x7F and no Key Usage`, { timeout: 600000 }, async (t) => {
  const seed = seedFor('cert-s14');
  t.diagnostic(`seed=${seed} count=${COUNT}`);
  const p = new Prng(seed);
  const ders = [];
  let badSerial = 0, ku = 0;
  const cns = new Set();
  for (let i = 0; i < COUNT; i++) {
    // every 50th certificate is forced onto a serial draw that starts with 0x00 (the 1-in-128 case that breaks parsers)
    const forceZero = i % 50 === 0;
    const rb = (n) => { const b = p.bytes(n); if (forceZero && n === 16) b[0] = 0x00; return b; };
    const id = generateIdentity({ randomBytes: rb });
    const { problems, fields } = checkProfile(id.certDer, { commonName: id.commonName });
    if (problems.length) assert.fail(`certificate ${i}: ${problems.join('; ')}`);
    if (fields.serial[0] < 1 || fields.serial[0] > 0x7f) badSerial++;
    if (id.certDer.includes(KU)) ku++;
    const x = new crypto.X509Certificate(id.certDer); // throws on CANNOT_PARSE_LEAF_CERT style errors
    if (x.subject !== `CN=${id.commonName}` || x.ca !== false || [...(x.keyUsage ?? [])].sort().join() !== '1.3.6.1.5.5.7.3.1,1.3.6.1.5.5.7.3.2') assert.fail(`certificate ${i}: Node reads ${x.subject} ca=${x.ca} usages=${x.keyUsage}`);
    if (!x.verify(x.publicKey)) assert.fail(`certificate ${i}: self-signature does not verify`);
    cns.add(id.commonName);
    ders.push(id.certDer);
  }
  assert.equal(badSerial, 0, 'serial first byte outside 0x01..0x7F');
  assert.equal(ku, 0, 'Key Usage OID 2.5.29.15 appeared in the DER (S114)');
  assert.equal(cns.size, COUNT, 'random CNs never repeat in this run');
  if (haveOpenssl()) {
    const bulk = opensslCountCerts(ders);
    assert.equal(bulk.status, 0, `openssl storeutl: ${bulk.stderr.slice(0, 300)}`);
    assert.match(bulk.stdout, new RegExp(`Total found: ${COUNT}\\b`));
    const pick = new Prng(seed + '/sample');
    const sample = new Set();
    while (sample.size < Math.min(25, COUNT)) sample.add(pick.int(COUNT));
    for (const idx of sample) {
      const { problems } = opensslJudge(ders[idx]);
      assert.deepEqual(problems, [], `openssl judge, certificate ${idx}`);
    }
  }
});
