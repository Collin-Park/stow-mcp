// Child process of dial_real.test.mjs (S13): runs the REAL pinnedDial with hostile environment variables set.
// Started by the test with arguments; started by `node --test` without arguments it does nothing.
import tls from 'node:tls';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { X509Certificate } from 'node:crypto';

if (process.argv[2]) {
  const { pinnedDial } = await import('../../../src/dial.mjs');
  const cfg = JSON.parse(process.argv[2]);
  // safety net only: the loopback dials below finish in milliseconds
  const clock = { now: () => Date.now(), setTimer: (ms, cb) => { const t = setTimeout(cb, ms); return { cancel: () => clearTimeout(t) }; } };
  const deps = { tls, clock, env: process.env };
  const read = (p) => fs.readFileSync(p, 'utf8');
  const phonePem = read(cfg.phoneCert);
  const pin = createHash('sha256').update(new X509Certificate(phonePem).raw).digest();
  const base = { host: '127.0.0.1', certPem: read(cfg.helperCert), keyPem: read(cfg.helperKey), phoneCertPem: phonePem, pin };
  const result = {};
  for (const [name, port] of [['rogue', cfg.roguePort], ['good', cfg.goodPort]]) {
    try {
      const sock = await pinnedDial(deps, { ...base, port });
      result[name] = { ok: true, protocol: sock.getProtocol(), alpn: sock.alpnProtocol };
      sock.write('hello\n');
      await new Promise((r) => setTimeout(r, 150)); // let the server finish its side of the handshake before we hang up
      sock.destroy();
    } catch (e) {
      result[name] = { ok: false, code: e.code };
    }
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
}
