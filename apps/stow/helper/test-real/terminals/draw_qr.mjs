// The small program that a terminal runs (spec-link S217): it draws the block of `renderQr` of the checkout under test with a FIXED THROWAWAY payload
// (no pairing, no secret), then waits so that the picture can be taken. usage: node draw_qr.mjs <src folder of the helper> [rows] [columns]
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const src = process.argv[2];
const { qrPayloadText, renderQr } = await import(pathToFileURL(path.join(src, 'qr.mjs')).href);
const payload = qrPayloadText(Buffer.alloc(32, 7), Buffer.alloc(16, 9), '192.168.1.23', 49517);
const rows = Number(process.argv[3] ?? process.stdout.rows ?? 24);
const columns = Number(process.argv[4] ?? process.stdout.columns ?? 80);
const drawn = renderQr(payload, { rows, columns });
if (!drawn.ok) { console.log(`window too small: ${drawn.needRows} x ${drawn.needColumns}`); } else { process.stdout.write(`${drawn.lines.join('\n')}\n`); }
console.log(`PAYLOAD ${payload}`);
setTimeout(() => {}, 60000);
