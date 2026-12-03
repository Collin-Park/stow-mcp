// The phone of the container suite (spec-link S216): the independent double of test/pairing/support (never src/), driven by JSON lines on
// stdin from cases.py, which owns the pseudo terminal. It reads the code that the helper DREW (the rows of half blocks), decodes it with the
// independent decoder of test/crypto/support/qrdecode.mjs, and pairs like a phone does. The session listener binds 0.0.0.0, because the
// helper dials the address that it saw (the container's own address), not 127.0.0.1.
// usage: node phone_driver.mjs <helper checkout folder>
//   in : {"op":"screen","text":"<all terminal output so far>"}  -> out {"op":"code","code":"123456","payload":"STOW1|..."}
//        {"op":"allow"}                                        -> out {"op":"done"}   (the link test of the helper can now succeed)
//        {"op":"stop"}                                         -> exits
import readline from 'node:readline';
import tls from 'node:tls';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const helper = process.argv[2];
const load = (rel) => import(pathToFileURL(path.join(helper, rel)).href);
const { RealPhone, parsePayload } = await load('test/pairing/support/connect_env.mjs');
const { parseRendering, decodeQr } = await load('test/crypto/support/qrdecode.mjs');
const { encodeLine, LineReader } = await load('test/pairing/support/wire.mjs');
const { pemOf } = await load('test/crypto/support/der.mjs');

/** The rows of the code in a terminal transcript, decoded; the margin does not matter (the box of the dark modules is cut out). */
function decodeScreen(transcript) {
  const rows = transcript.split(/\r?\n/).map((l) => l.replace(/\x1b\[(?![0-9;]*m)[0-9;?]*[A-Za-z]/g, '')).filter((l) => /\x1b\[48;5;(?:16|231);38;5;(?:16|231)m/.test(l)).map((l) => l.slice(l.indexOf('\x1b[48;5;'))); // v1.9.3 draws 256-colour cells (48;5;16 / 48;5;231)
  if (rows.length < 17) throw new Error(`the drawn code has ${rows.length} rows of half blocks`);
  const { modules } = parseRendering(rows.slice(-Math.min(rows.length, 60)));
  const dark = [];
  modules.forEach((r, y) => r.forEach((v, x) => { if (v) dark.push([x, y]); }));
  const [x0, x1] = [Math.min(...dark.map((d) => d[0])), Math.max(...dark.map((d) => d[0]))];
  const [y0, y1] = [Math.min(...dark.map((d) => d[1])), Math.max(...dark.map((d) => d[1]))];
  const crop = modules.slice(y0, y1 + 1).map((r) => r.slice(x0, x1 + 1));
  return decodeQr(crop).text;
}

let phone = null;
let confirm = null;
const send = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const rl = readline.createInterface({ input: process.stdin });
for await (const line of rl) {
  const msg = JSON.parse(line);
  try {
    if (msg.op === 'screen') {
      const payload = decodeScreen(msg.text);
      const parsed = parsePayload(payload);
      phone = new RealPhone({}, 'container');
      phone.scan(payload);
      if (!(await phone.dial(parsed.ip, parsed.port))) throw new Error('the pin of the helper certificate failed');
      await phone.hello(); await phone.reveal(); await phone.proof();
      send({ op: 'code', code: phone.sp.code, payload, address: `${parsed.ip}:${parsed.port}` });
    } else if (msg.op === 'allow') {
      phone.allow();
      confirm = await phone.next();
      const done = phone.sp.onConfirm(confirm);
      const helperPem = pemOf('CERTIFICATE', phone.helperDer);
      const server = tls.createServer({ cert: phone.id.pem, key: phone.id.keyPem, ca: [helperPem], requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.3', maxVersion: 'TLSv1.3', ALPNProtocols: ['stow/1'] }, (s) => {
        const r = new LineReader(s);
        r.next(8000).then((f) => { if (f.t === 'open') s.write(encodeLine({ t: 'ready', v: 1, app: '1.0.0', minHelper: '0.1.0' })); }).catch(() => {});
        s.on('error', () => {});
      });
      server.on('tlsClientError', () => {});
      await new Promise((r) => server.listen(phone.sp.port, '0.0.0.0', r));
      phone.send(done);
      send({ op: 'done' });
    } else if (msg.op === 'stop') {
      process.exit(0);
    }
  } catch (error) {
    send({ op: 'error', message: String(error?.stack ?? error) });
  }
}
