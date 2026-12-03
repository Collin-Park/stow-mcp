// Loader and byte-value decoder of apps/stow/vectors/link-v1.json (api-link-v1 section 11).
import fs from 'node:fs';

const FILE = new URL('../../../../vectors/link-v1.json', import.meta.url);
export const vectors = JSON.parse(fs.readFileSync(FILE, 'utf8'));

/** BV (byte value) = {hex} | {utf8} | {repeat:{BV...}, count} | {seq:{start,step,count}} | {cat:[BV...]} */
export function bv(v) {
  if (v.hex !== undefined) return Buffer.from(v.hex, 'hex');
  if (v.utf8 !== undefined) return Buffer.from(v.utf8, 'utf8');
  if (v.repeat !== undefined) return Buffer.concat(Array.from({ length: v.repeat.count }, () => bv(v.repeat)).map((b) => b));
  if (v.seq !== undefined) {
    const out = Buffer.alloc(v.seq.count);
    for (let i = 0; i < v.seq.count; i++) out[i] = (((v.seq.start + v.seq.step * i) % 256) + 256) % 256;
    return out;
  }
  if (v.cat !== undefined) return Buffer.concat(v.cat.map(bv));
  throw new Error('unknown byte value ' + JSON.stringify(v));
}
