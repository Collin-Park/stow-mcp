// S8 (source scan): no weak random source, no clock or process access, no OS key generation, in the modules of the crypto group.
// S6: no use of Node's colon-separated fingerprint string outside the tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const SRC = new URL('../../src/', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, SRC), 'utf8');
/** Remove comments and string/template contents the simple way, enough for a keyword scan. */
function code(text) {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1 ');
}

const CRYPTO_MODULES = ['bytes.mjs', 'cert.mjs', 'link_crypto.mjs'];
const PAIRING_MODULES = ['pairing.mjs', 'qr.mjs'];

test('S8 source scan: crypto modules use no Math.random, Random(, crypto.randomBytes, randomFill, randomUUID, randomInt, getRandomValues or generateKeyPair', () => {
  for (const f of [...CRYPTO_MODULES, ...PAIRING_MODULES]) {
    const c = code(read(f));
    for (const bad of [/Math\.random/, /\bRandom\s*\(/, /crypto\.randomBytes/, /\brandomFill(Sync)?\b/, /\brandomUUID\b/, /\brandomInt\b/, /getRandomValues/, /generateKeyPair(Sync)?\b/, /generateKey(Sync)?\b/]) {
      assert.doesNotMatch(c, bad, `${f} matches ${bad}`);
    }
    assert.doesNotMatch(c, /import\s*\{[^}]*\brandomBytes\b[^}]*\}\s*from\s*['"](node:)?crypto['"]/, `${f} imports randomBytes from node:crypto (it must be injected)`);
  }
});

test('S8 source scan: the pure modules (bytes, link_crypto, cert, pairing, qr) read no clock, timer or process state', () => {
  for (const f of [...CRYPTO_MODULES, ...PAIRING_MODULES]) {
    const c = code(read(f));
    for (const bad of [/\bDate\.now\b/, /new Date\s*\(/, /performance\.now/, /\bsetTimeout\b/, /\bsetInterval\b/, /\bsetImmediate\b/, /AbortSignal\.timeout/, /\bprocess\./]) {
      assert.doesNotMatch(c, bad, `${f} matches ${bad}`);
    }
  }
});

test('S6 source scan: no module of src uses Node fingerprint256 or fingerprint (the colon string form is never compared)', () => {
  for (const f of fs.readdirSync(SRC).filter((x) => x.endsWith('.mjs'))) {
    const c = code(read(f));
    assert.doesNotMatch(c, /fingerprint(256|512)\b|\.fingerprint\b(?!\s*\()/, `${f} uses a Node certificate fingerprint string`);
  }
});

test('S6 source scan: bytes.mjs compares with timingSafeEqual after a length check', () => {
  const c = code(read('bytes.mjs'));
  assert.match(c, /timingSafeEqual/);
  assert.match(c, /\.length\s*(!==|!=|===|==)\s*[\w.]+\.length|\.byteLength/);
});

test('S8 source scan: cert.mjs and pairing.mjs take their randomness from the injected randomBytes (the call appears)', () => {
  assert.match(code(read('cert.mjs')), /randomBytes\s*\(\s*32\s*\)/);
  assert.match(code(read('cert.mjs')), /randomBytes\s*\(\s*16\s*\)/);
  assert.match(code(read('cert.mjs')), /randomBytes\s*\(\s*8\s*\)/);
  assert.match(code(read('pairing.mjs')), /randomBytes\s*\(\s*16\s*\)/);
});

// S6 / API 0.2 / D14: secrets and MACs are compared only through ctEquals (bytes.mjs) or pinMatches. `bytes.mjs` is the one module that calls
// timingSafeEqual (its use is pinned by bytes.test.mjs and by pairing/ct_compare.test.mjs, which reads the values compared).
test('S6 source scan: no module except bytes.mjs calls timingSafeEqual, Buffer.equals, Buffer.compare or localeCompare; pairing.mjs imports ctEquals from bytes.mjs', () => {
  for (const f of fs.readdirSync(SRC).filter((x) => x.endsWith('.mjs') && x !== 'bytes.mjs')) {
    const c = code(read(f));
    assert.doesNotMatch(c, /\btimingSafeEqual\b/, `${f} calls timingSafeEqual itself (use ctEquals)`);
    assert.doesNotMatch(c, /\.equals\s*\(/, `${f} compares with .equals( (use ctEquals)`);
    assert.doesNotMatch(c, /\bBuffer\.compare\s*\(|\.compare\s*\(|\.localeCompare\s*\(/, `${f} compares with compare (use ctEquals)`);
  }
  const p = code(read('pairing.mjs'));
  assert.match(p, /import\s*\{[^}]*\bctEquals\b[^}]*\}\s*from\s*['"]\.\/bytes\.mjs['"]/, 'pairing.mjs does not import ctEquals from ./bytes.mjs');
  assert.match(p, /\bctEquals\s*\(/, 'pairing.mjs never calls ctEquals');
});

test('S6 source scan: no line of src compares an encoded secret or MAC with ===, !==, == or != after hexOf, b64u, toString(hex|base64|base64url)', () => {
  for (const f of fs.readdirSync(SRC).filter((x) => x.endsWith('.mjs') && x !== 'bytes.mjs' && x !== 'texts.mjs')) {
    code(read(f)).split('\n').forEach((line, i) => {
      if (!/(===|!==|[^=!<>]==[^=]|!=[^=])/.test(line)) return;
      assert.doesNotMatch(line, /\b(hexOf|b64u)\s*\(|toString\(\s*['"](hex|base64|base64url)['"]/, `${f}:${i + 1} compares an encoded value: ${line.trim()}`);
    });
  }
});
