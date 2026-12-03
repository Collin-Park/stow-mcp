// A static npm registry for the container suite (spec-link S216): it serves ONE package, the tarball that `npm pack` made of this
// checkout, and answers 404 for every other name (like a company registry that does not know stow-mcp's neighbours).
// usage: node registry.mjs <dir with the .tgz> <port>      (the base url comes from the Host header, so it works behind any docker name)
import http from 'node:http';
import crypto from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const [dir, portText] = process.argv.slice(2);
const file = readdirSync(dir).find((f) => f.endsWith('.tgz'));
if (file === undefined) throw new Error(`no .tgz in ${dir}`);
const tgz = readFileSync(path.join(dir, file));

/** The package.json inside the tarball (the first `package/package.json` entry of the tar stream). */
function packageJson(buffer) {
  const tar = zlib.gunzipSync(buffer);
  for (let at = 0; at + 512 <= tar.length;) {
    const name = tar.subarray(at, at + 100).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(tar.subarray(at + 124, at + 136).toString('utf8').replace(/\0.*$/s, '').trim() || '0', 8);
    if (name === 'package/package.json') return JSON.parse(tar.subarray(at + 512, at + 512 + size).toString('utf8'));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error('no package.json in the tarball');
}
const manifest = packageJson(tgz);
const integrity = `sha512-${crypto.createHash('sha512').update(tgz).digest('base64')}`;
const shasum = crypto.createHash('sha1').update(tgz).digest('hex');
const tarballName = `${manifest.name}-${manifest.version}.tgz`;

const server = http.createServer((req, res) => {
  const base = `http://${req.headers.host}`;
  const url = decodeURIComponent((req.url ?? '/').split('?')[0]);
  const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'content-type': type }); res.end(body); };
  if (url === `/${manifest.name}`) {
    const version = { ...manifest, _id: `${manifest.name}@${manifest.version}`, dist: { tarball: `${base}/${manifest.name}/-/${tarballName}`, integrity, shasum } };
    return send(200, JSON.stringify({ _id: manifest.name, name: manifest.name, 'dist-tags': { latest: manifest.version }, versions: { [manifest.version]: version }, time: { modified: '2026-01-01T00:00:00.000Z', created: '2026-01-01T00:00:00.000Z', [manifest.version]: '2026-01-01T00:00:00.000Z' } }));
  }
  if (url === `/${manifest.name}/-/${tarballName}`) return send(200, tgz, 'application/octet-stream');
  if (url === '/-/ping') return send(200, '{}');
  return send(404, JSON.stringify({ error: 'Not found' }));
});
server.listen(Number(portText ?? 4873), '0.0.0.0', () => console.log(`registry for ${manifest.name}@${manifest.version} on ${portText ?? 4873}`));
