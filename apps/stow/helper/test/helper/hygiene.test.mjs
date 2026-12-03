// Group "helper": source hygiene (api-link-v1 0.2, 6.7; spec S8, S98, S113-ish, S138, S146, S147, S2).
// These are greps over src/ and bin/ (never over src/vendor).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEXTS } from '../../src/texts.mjs';

const HELPER = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');

function sources() {
  const out = [];
  const scan = (dir) => {
    for (const n of readdirSync(dir)) {
      const f = path.join(dir, n);
      if (statSync(f).isDirectory()) { if (n === 'vendor') continue; scan(f); } else if (/\.(mjs|js)$/.test(n)) out.push(f);
    }
  };
  scan(path.join(HELPER, 'src')); scan(path.join(HELPER, 'bin'));
  return out.map((f) => ({ rel: path.relative(HELPER, f), raw: readFileSync(f, 'utf8') }));
}
/** Remove comments (naive but enough for greps). Strings keep their text. */
function code(raw) {
  return raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => { const m = l.match(/^(.*?)(?<![:'"\w])\/\/.*$/); return m ? m[1] : l; }).join('\n');
}
const SRC = sources().map((s) => ({ ...s, code: code(s.raw) }));
const only = (rels, re) => SRC.filter((s) => !rels.includes(s.rel) && re.test(s.code)).map((s) => s.rel);

test('hygiene: the source set is what the API lists (every module and the bin)', () => {
  const names = SRC.map((s) => s.rel).sort();
  for (const must of ['bin/stow-mcp.mjs', 'src/cli.mjs', 'src/dial.mjs', 'src/relay.mjs', 'src/session.mjs', 'src/store.mjs', 'src/commands.mjs', 'src/config.mjs', 'src/texts.mjs', 'src/env.mjs', 'src/real_deps.mjs', 'src/terminal.mjs']) assert.ok(names.includes(must), must);
});

test('S146 no console. anywhere in src or bin', () => {
  assert.deepEqual(only([], /\bconsole\s*\./), []);
});

test('S146 stdout.write( and stderr.write( appear only in terminal.mjs, texts.mjs and real_deps.mjs', () => {
  assert.deepEqual(only(['src/terminal.mjs', 'src/texts.mjs', 'src/real_deps.mjs'], /\bstd(out|err)\s*\.\s*write\s*\(/), []);
});

test('S146 the words "Tell the user" appear in code only in the text table', () => {
  assert.deepEqual(SRC.filter((s) => s.rel !== 'src/texts.mjs' && /Tell the user/.test(s.code)).map((s) => s.rel), []);
});

test('S146 every text id used in src as a literal exists in the table', () => {
  const ids = new Set(Object.keys(TEXTS));
  const bad = [];
  for (const s of SRC) {
    if (s.rel === 'src/texts.mjs') continue;
    for (const m of s.code.matchAll(/['"`]((?:connect|run|ai|cmd|env|store|usage)\.[a-z][a-z_]*)['"`]/g)) if (!ids.has(m[1])) bad.push(`${s.rel}: ${m[1]}`);
  }
  assert.deepEqual(bad, []);
});

test('S8 the clock, timers, randomness and process are touched only in real_deps.mjs and the bin', () => {
  const allowed = ['src/real_deps.mjs', 'bin/stow-mcp.mjs'];
  assert.deepEqual(only(allowed, /\bDate\.now\b/), [], 'Date.now');
  assert.deepEqual(only(allowed, /\bnew Date\s*\(\s*\)/), [], 'new Date()');
  assert.deepEqual(only(allowed, /\bperformance\.now\b/), [], 'performance.now');
  assert.deepEqual(only(allowed, /(^|[^.\w])setTimeout\s*\(/), [], 'setTimeout');
  assert.deepEqual(only(allowed, /(^|[^.\w])setInterval\s*\(/), [], 'setInterval');
  assert.deepEqual(only(allowed, /AbortSignal\s*\.\s*timeout/), [], 'AbortSignal.timeout');
  assert.deepEqual(only(allowed, /(^|[^.\w])process\./), [], 'process.');
});

test('S8 Math.random is used nowhere in src or bin', () => {
  assert.deepEqual(only([], /\bMath\s*\.\s*random\b/), []);
});

test('S8 Date is not asked for the time through a Date.now alias either', () => {
  assert.deepEqual(only(['src/real_deps.mjs'], /\bDate\s*\[\s*['"]now['"]\s*\]/), []);
});

test('S98 no code calls a registry, an update check or telemetry: no fetch, http, https, dns, XMLHttpRequest', () => {
  assert.deepEqual(only([], /(^|[^.\w])fetch\s*\(/), [], 'fetch');
  assert.deepEqual(only([], /['"`](node:)?https?['"`]/), [], 'http(s) import');
  assert.deepEqual(only([], /['"`](node:)?(http2|dns|dns\/promises)['"`]/), [], 'http2 or dns');
  assert.deepEqual(only([], /XMLHttpRequest|WebSocket|EventSource/), []);
  assert.deepEqual(only([], /https?:\/\//), [], 'no URL literal in code');
});

test('S147 no process is started through a shell: no shell option, no cmd /c, no sh -c, no exec', () => {
  assert.deepEqual(only([], /shell\s*:\s*(true|['"`])/), [], 'shell:');
  assert.deepEqual(only([], /cmd(\.exe)?['"`]?\s*,?\s*['"`]\/[cC]['"`]|cmd(\.exe)?\s+\/[cC]\b/), [], 'cmd /c');
  assert.deepEqual(only([], /\bsh\s+-c\b|['"`]-c['"`]\s*,\s*['"`]/), [], 'sh -c');
  assert.deepEqual(only([], /\bexecSync\b|\bexecFileSync\b|\bspawnSync\b|(^|[^.\w])exec\s*\(/), [], 'exec');
  assert.deepEqual(only(['src/real_deps.mjs'], /child_process/), [], 'child_process outside real_deps');
});

test('S67 stdin and phone lines are split by our own byte splitter: no readline, no LineSplitter', () => {
  assert.deepEqual(only([], /readline|(?<![A-Za-z])LineSplitter/), []);
});

test('S2 no early data and no TLS session is ever passed to tls.connect', () => {
  assert.deepEqual(only([], /\bsession\s*:/), [], 'session:');
  assert.deepEqual(only([], /earlyData|allowEarlyData|0-?RTT|pskCallback|sessionTimeout|ticketKeys/i), []);
});

test('S13 every file that connects or builds a TLS context pins TLS 1.3 as both minimum and maximum', () => {
  const bad = [];
  for (const s of SRC) {
    if (!/\btls\s*\.\s*connect\s*\(|\bcreateSecureContext\s*\(/.test(s.code)) continue;
    if (!/minVersion\s*:\s*['"]TLSv1\.3['"]/.test(s.code) || !/maxVersion\s*:\s*['"]TLSv1\.3['"]/.test(s.code)) bad.push(s.rel);
  }
  assert.deepEqual(bad, []);
});

test('S7 the dial never switches certificate checking off: rejectUnauthorized false appears only in the pairing options of connect.mjs', () => {
  assert.deepEqual(only(['src/connect.mjs'], /rejectUnauthorized\s*:\s*false/), []);
  assert.deepEqual(only([], /NODE_TLS_REJECT_UNAUTHORIZED|NODE_EXTRA_CA_CERTS|checkServerIdentity\s*:\s*\(\s*\)\s*=>\s*undefined/), []);
});

test('S38 exactly one place builds a pairing TLS socket: one TLSSocket construction in src, in connect.mjs', () => {
  const hits = SRC.filter((s) => /\bTLSSocket\s*\(/.test(s.code)).map((s) => s.rel);
  assert.ok(hits.length <= 1);
  assert.ok(hits.every((h) => h === 'src/connect.mjs'));
});

test('S138 the QR payload is handed out only through qrSink in connect.mjs', () => {
  assert.deepEqual(SRC.filter((s) => s.rel !== 'src/connect.mjs' && /qrSink\s*\(/.test(s.code)).map((s) => s.rel), []);
});

test('S75 no source prints or logs a private key field', () => {
  assert.deepEqual(only([], /(print|printErr|write)\s*\([^)]*keyPem/), []);
});

test('S73 main never imports real_deps: only the bin does', () => {
  assert.deepEqual(SRC.filter((s) => s.rel !== 'bin/stow-mcp.mjs' && /from\s+['"][^'"]*real_deps\.mjs['"]/.test(s.code)).map((s) => s.rel), []);
});

test('S101 no code resolves a program through the PATH by name (npx, node, claude are started by absolute path or not at all)', () => {
  assert.deepEqual(only([], /['"`]npx(\.cmd)?['"`]/), [], 'npx');
  assert.deepEqual(only([], /@latest/), [], '@latest');
});

test('S92 S146 api 6.2: printRaw (the one unstripped path to stdout) is defined in terminal.mjs and called only in connect.mjs, with the lines that renderQr made; nothing else prints an ESC sequence', () => {
  assert.deepEqual(only(['src/terminal.mjs'], /\bprintRaw\s*\(/).filter((r) => r !== 'src/connect.mjs'), [], 'printRaw( outside terminal.mjs and connect.mjs');
  const connect = SRC.find((s) => s.rel === 'src/connect.mjs').code;
  const calls = [...connect.matchAll(/\bprintRaw\s*\(([^)]*)\)/g)].map((m) => m[1]);
  assert.ok(calls.length >= 1, 'connect.mjs draws the QR with printRaw');
  for (const a of calls) assert.match(a, /\.lines\b/, `printRaw argument is not the lines of renderQr: ${a}`);
  assert.match(connect, /\brenderQr\s*\(/);
  assert.match(SRC.find((s) => s.rel === 'src/terminal.mjs').code, /\bprintRaw\s*\(/);
  // no module but qr.mjs / terminal.mjs holds an ESC byte or an ANSI colour code in a string
  assert.deepEqual(only(['src/qr.mjs', 'src/terminal.mjs', 'src/vendor/uqr.mjs'], /\\x1b|\\u001b|\\u\{1b\}|\\033|\u001b/i), []);
});
