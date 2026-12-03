// Self-check of the independent QR decoder against the vendored encoder (all 8 masks, many payloads) and against damage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { encode } from '../../src/vendor/uqr.mjs';
import { decodeQr } from './support/qrdecode.mjs';
import { Prng } from './support/prng.mjs';

const payload = (p) => `STOW1|${p.bytes(32).toString('base64url')}|${p.bytes(16).toString('base64url')}|192.168.${p.int(256)}.${1 + p.int(254)}:${1024 + p.int(60000)}`;

test('selfcheck: the decoder reads what the vendored encoder writes, for every mask and 80 payloads of 86..94 characters (version 5, 37x37)', () => {
  const p = new Prng('qr-selfcheck');
  for (let i = 0; i < 80; i++) {
    const text = payload(p);
    for (const maskPattern of [-1, i % 8]) {
      const r = encode(text, { ecc: 'L', border: 0, maskPattern });
      assert.equal(r.size, 37);
      const d = decodeQr(r.data);
      assert.equal(d.text, text);
      assert.equal(d.version, 5);
      assert.equal(d.level, 'L');
      if (maskPattern >= 0) assert.equal(d.mask, maskPattern);
    }
  }
});

test('selfcheck: the decoder refuses damage (a flipped data module, a flipped format bit, a wrong error-correction level)', () => {
  const text = 'STOW1|ERERERERERERERERERERERERERERERERERERERERERE|MzMzMzMzMzMzMzMzMzMzMw|192.168.1.23:49517';
  const r = encode(text, { ecc: 'L', border: 0 });
  const flip = (m, x, y) => m.map((row, yy) => row.map((v, xx) => (xx === x && yy === y ? !v : v)));
  assert.throws(() => decodeQr(flip(r.data, 20, 20)), /Reed-Solomon|syndrome/);
  assert.throws(() => decodeQr(flip(r.data, 8, 2)), /format/);
  const m = encode(text, { ecc: 'M', border: 0 });
  assert.throws(() => decodeQr(m.data), /not L/);
});
