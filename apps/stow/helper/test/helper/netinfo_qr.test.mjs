// Group "helper": address choice and QR sizing (api-link-v1 6.4, 6.5). Rules S34, S135, S138 (no payload text in output), S24 (qr vectors).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isRfc1918, looksVirtual, selectPairingAddress, VIRTUAL_PREFIXES } from '../../src/netinfo.mjs';
import { qrPayloadText, qrModules, neededSize, renderQr } from '../../src/qr.mjs';
import { parseRendering } from '../crypto/support/qrdecode.mjs';

const VECTORS = JSON.parse(readFileSync(new URL('../../../vectors/link-v1.json', import.meta.url), 'utf8'));
const addr = (address, o = {}) => ({ address, netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal: false, cidr: `${address}/24`, ...o });
const v6 = (address) => ({ address, netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', mac: '00:00:00:00:00:00', internal: false, cidr: `${address}/64`, scopeid: 0 });

// ================================================================ isRfc1918, looksVirtual

const RFC = { '10.0.0.1': true, '10.255.255.255': true, '172.15.255.255': false, '172.16.0.0': true, '172.31.255.255': true, '172.32.0.0': false, '192.168.0.1': true, '192.168.255.255': true, '192.169.0.1': false, '192.167.255.255': false, '8.8.8.8': false, '127.0.0.1': false, '169.254.1.1': false, '0.0.0.0': false, '100.64.0.1': false, '11.0.0.1': false, '::1': false, 'fe80::1': false, abc: false, '': false, '10.0.0': false, '10.0.0.256': false, '010.0.0.1': false, '10.0.0.1 ': false, '10.0.0.1/8': false, '1.2.3.4.5': false, '+10.0.0.1': false, '0x0a.0.0.1': false, '::ffff:10.0.0.1': false };
for (const [ip, want] of Object.entries(RFC)) test(`S34 isRfc1918(${JSON.stringify(ip)}) = ${want}`, () => assert.equal(isRfc1918(ip), want));

test('S34 the list of virtual interface prefixes is the one of the API', () => {
  assert.deepEqual([...VIRTUAL_PREFIXES], ['utun', 'tun', 'wg', 'tailscale', 'docker', 'br-', 'vEthernet', 'vmnet', 'virbr', 'veth', 'vboxnet', 'bridge']);
});
for (const n of ['utun3', 'tun0', 'wg0', 'tailscale0', 'docker0', 'br-1a2b3c', 'vEthernet (WSL)', 'vmnet8', 'virbr0', 'veth12ab', 'vboxnet0', 'bridge100', 'UTUN3', 'Docker0', 'VETHERNET (Default Switch)']) {
  test(`S34 looksVirtual(${JSON.stringify(n)}) is true`, () => assert.equal(looksVirtual(n), true));
}
for (const n of ['en0', 'eth0', 'wlan0', 'Wi-Fi', 'Ethernet', 'Ethernet 2', 'lo0', 'wlp3s0', 'enp5s0', 'br0', 'myutun0', 'xdocker0', '']) {
  test(`S34 looksVirtual(${JSON.stringify(n)}) is false (a prefix, not a substring)`, () => assert.equal(looksVirtual(n), false));
}

// ================================================================ selectPairingAddress (S34 a to e)

test('S34 (a) one Wi-Fi interface that is also the routed address: one, with the interface name', () => {
  assert.deepEqual(selectPairingAddress({ interfaces: { en0: [addr('192.168.1.23'), v6('fe80::1')], lo0: [addr('127.0.0.1', { internal: true })] }, routeIp: '192.168.1.23' }), { kind: 'one', address: '192.168.1.23', iface: 'en0' });
});

test('S34 (b) a VPN interface first: the owner is asked, the routed candidate is listed first, numbers start at 1', () => {
  const r = selectPairingAddress({ interfaces: { utun3: [addr('10.8.0.2')], en0: [addr('192.168.1.23')] }, routeIp: '192.168.1.23' });
  assert.deepEqual(r, { kind: 'ask', candidates: [{ n: 1, address: '192.168.1.23', iface: 'en0' }, { n: 2, address: '10.8.0.2', iface: 'utun3' }] });
});

test('S34 (c) Docker first: asks, routed candidate first', () => {
  const r = selectPairingAddress({ interfaces: { docker0: [addr('172.17.0.1')], eth0: [addr('192.168.1.23')] }, routeIp: '192.168.1.23' });
  assert.equal(r.kind, 'ask');
  assert.deepEqual(r.candidates.map((c) => [c.n, c.address, c.iface]), [[1, '192.168.1.23', 'eth0'], [2, '172.17.0.1', 'docker0']]);
});

test('S34 (d) two Wi-Fi or Ethernet cards: asks with both, in interface order after the routed one', () => {
  const r = selectPairingAddress({ interfaces: { en1: [addr('10.0.0.5')], en0: [addr('192.168.1.23')], en2: [addr('172.16.4.4')] }, routeIp: '192.168.1.23' });
  assert.deepEqual(r.candidates.map((c) => c.address), ['192.168.1.23', '10.0.0.5', '172.16.4.4']);
});

test('S34 (e) a Hyper-V or WSL adapter that is the only and the routed candidate still asks, with that one candidate', () => {
  const r = selectPairingAddress({ interfaces: { 'vEthernet (WSL)': [addr('172.20.0.1')] }, routeIp: '172.20.0.1' });
  assert.deepEqual(r, { kind: 'ask', candidates: [{ n: 1, address: '172.20.0.1', iface: 'vEthernet (WSL)' }] });
});

test('S34 one candidate that is not the routed address asks; so does a missing route (routeIp null)', () => {
  const a = selectPairingAddress({ interfaces: { en0: [addr('192.168.1.23')] }, routeIp: '10.9.9.9' });
  assert.deepEqual(a, { kind: 'ask', candidates: [{ n: 1, address: '192.168.1.23', iface: 'en0' }] });
  const b = selectPairingAddress({ interfaces: { en0: [addr('192.168.1.23')] }, routeIp: null });
  assert.deepEqual(b, { kind: 'ask', candidates: [{ n: 1, address: '192.168.1.23', iface: 'en0' }] });
});

test('S34 no private IPv4 address at all is refused with reason none (public, link-local, IPv6 only and loopback do not count)', () => {
  for (const interfaces of [{}, { eth0: [addr('8.8.8.8')] }, { eth0: [addr('169.254.3.3')] }, { eth0: [v6('fe80::1')] }, { lo0: [addr('127.0.0.1', { internal: true })] }, { en0: [addr('192.168.1.5', { internal: true })] }]) {
    assert.deepEqual(selectPairingAddress({ interfaces, routeIp: null }), { kind: 'refused', reason: 'none' }, JSON.stringify(Object.keys(interfaces)));
  }
});

test('S34 a public address is never a candidate, also when it is the routed one', () => {
  const r = selectPairingAddress({ interfaces: { eth0: [addr('8.8.8.8')], en0: [addr('192.168.1.23')] }, routeIp: '8.8.8.8' });
  assert.ok(!JSON.stringify(r).includes('8.8.8.8'));
});

test('S34 two addresses on one interface are two candidates', () => {
  const r = selectPairingAddress({ interfaces: { en0: [addr('192.168.1.23'), addr('10.0.0.9')] }, routeIp: '192.168.1.23' });
  assert.deepEqual(r.candidates.map((c) => [c.n, c.address, c.iface]), [[1, '192.168.1.23', 'en0'], [2, '10.0.0.9', 'en0']]);
});

test('S34 --ip that is public is refused with reason public', () => {
  assert.deepEqual(selectPairingAddress({ interfaces: { en0: [addr('192.168.1.23')] }, routeIp: '192.168.1.23', ip: '8.8.8.8' }), { kind: 'refused', reason: 'public' });
});

test('S34 --ip that is private but not an address of this computer is refused with reason not_local', () => {
  assert.deepEqual(selectPairingAddress({ interfaces: { en0: [addr('192.168.1.23')] }, routeIp: '192.168.1.23', ip: '192.168.1.99' }), { kind: 'refused', reason: 'not_local' });
});

test('S34 --ip that is a candidate is taken as the owner chose it, also on a virtual interface and with other candidates around', () => {
  const interfaces = { utun3: [addr('10.8.0.2')], en0: [addr('192.168.1.23')] };
  assert.deepEqual(selectPairingAddress({ interfaces, routeIp: '192.168.1.23', ip: '10.8.0.2' }), { kind: 'one', address: '10.8.0.2', iface: 'utun3' });
  assert.deepEqual(selectPairingAddress({ interfaces, routeIp: '192.168.1.23', ip: '192.168.1.23' }), { kind: 'one', address: '192.168.1.23', iface: 'en0' });
});

test('S34 --ip is checked first: a bad --ip is refused even when there is no candidate', () => {
  assert.deepEqual(selectPairingAddress({ interfaces: {}, routeIp: null, ip: '8.8.8.8' }), { kind: 'refused', reason: 'public' });
});

// ================================================================ QR (S24, S135, S138)

function bv(v) {
  if (v.hex !== undefined) return Buffer.from(v.hex, 'hex');
  if (v.utf8 !== undefined) return Buffer.from(v.utf8, 'utf8');
  if (v.repeat) return Buffer.concat(Array.from({ length: v.repeat.count }, () => bv(v.repeat)));
  if (v.seq) return Buffer.from(Array.from({ length: v.seq.count }, (_, i) => ((v.seq.start + i * v.seq.step) % 256 + 256) % 256));
  if (v.cat) return Buffer.concat(v.cat.map(bv));
  throw new Error('bad BV');
}

for (const q of VECTORS.qr) {
  test(`S24 qrPayloadText vector ${q.id}`, () => {
    const text = qrPayloadText(bv(q.fpH), bv(q.s), q.ip, q.port);
    assert.equal(text, q.payload);
    assert.equal(text.length, q.length);
    assert.ok(text.length >= 86 && text.length <= 94);
  });
}

test('S24 qrPayloadText throws on a fingerprint or secret of the wrong length', () => {
  assert.throws(() => qrPayloadText(Buffer.alloc(31), Buffer.alloc(16), '10.0.0.1', 49517));
  assert.throws(() => qrPayloadText(Buffer.alloc(33), Buffer.alloc(16), '10.0.0.1', 49517));
  assert.throws(() => qrPayloadText(Buffer.alloc(32), Buffer.alloc(15), '10.0.0.1', 49517));
  assert.throws(() => qrPayloadText(Buffer.alloc(32), Buffer.alloc(17), '10.0.0.1', 49517));
});

const SAMPLE = VECTORS.qr[0].payload;
const SAMPLE2 = VECTORS.qr[VECTORS.qr.length - 1].payload;

test('S135 qrModules of a payload (86 to 94 characters) is a 37 by 37 matrix of booleans with the three finder patterns', () => {
  for (const text of [SAMPLE, SAMPLE2]) {
    const m = qrModules(text);
    assert.equal(m.length, 37);
    for (const row of m) { assert.equal(row.length, 37); assert.ok(row.every((x) => typeof x === 'boolean')); }
    const finder = (r0, c0) => {
      for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) {
        const ring = r === 0 || r === 6 || c === 0 || c === 6; const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        assert.equal(m[r0 + r][c0 + c], ring || core, `finder at ${r0},${c0} cell ${r},${c}`);
      }
    };
    finder(0, 0); finder(0, 30); finder(30, 0);
  }
});

test('S135 qrModules is deterministic and depends on the text', () => {
  assert.deepEqual(qrModules(SAMPLE), qrModules(SAMPLE));
  assert.notDeepEqual(qrModules(SAMPLE), qrModules(SAMPLE2));
});

// v1.9.2 (S197) changed these three tests: three text lines under the code (no blank line), so rows = ceil(columns / 2) + 3 and a default 80x24 window is enough.
test('S135 S197 neededSize: columns = modules + 2 * margin, rows = ceil(columns / 2) + 3; margin defaults to 2', () => {
  assert.deepEqual(neededSize(37), { rows: 24, columns: 41 });
  assert.deepEqual(neededSize(37, 2), { rows: 24, columns: 41 });
  assert.deepEqual(neededSize(37, 3), { rows: 25, columns: 43 });
  assert.deepEqual(neededSize(21), { rows: 16, columns: 25 });
  assert.deepEqual(neededSize(33, 2), { rows: 22, columns: 37 });
});

test('S135 S197 a default 80 by 24 window is big enough: the QR is drawn; 23 rows are too small, the need is 24 rows by 41 columns', () => {
  const r = renderQr(SAMPLE, { rows: 24, columns: 80 });
  assert.equal(r.ok, true);
  assert.equal(r.lines.length, 21);
  assert.deepEqual(renderQr(SAMPLE, { rows: 23, columns: 80 }), { ok: false, reason: 'window_too_small', needRows: 24, needColumns: 41 });
});

test('S135 S197 one row or one column short is too small; exactly enough is fine', () => {
  assert.equal(renderQr(SAMPLE, { rows: 23, columns: 120 }).ok, false);
  assert.equal(renderQr(SAMPLE, { rows: 60, columns: 40 }).ok, false);
  assert.equal(renderQr(SAMPLE, { rows: 24, columns: 41 }).ok, true);
  assert.equal(renderQr(SAMPLE, { rows: 100, columns: 200 }).ok, true);
});

test('S135 the rendered QR has a margin of at least 2 modules, even when 0 or 1 is asked', () => {
  for (const margin of [undefined, 0, 1, 2]) {
    const r = renderQr(SAMPLE, { rows: 60, columns: 120, ...(margin === undefined ? {} : { margin }) });
    assert.equal(r.ok, true);
    assert.ok(r.margin >= 2, `margin ${r.margin} for ${margin}`);
  }
});

const strip = (s) => s.replace(/\u001b\[[0-9;]*m/g, '');

test('S135 S201 the lines are blanks and lower half blocks with explicit 256-colour codes, one reset per line, and fit the needed size', () => {
  const r = renderQr(SAMPLE, { rows: 60, columns: 120 });
  assert.equal(r.margin, 2);
  assert.equal(r.lines.length, 21);
  for (const line of r.lines) {
    assert.match(line, /48;5;(16|231)/, 'explicit background');
    assert.ok(line.endsWith('\u001b[0m'), 'reset at the line end');
    assert.equal(line.split('\u001b[0m').length - 1, 1, 'one reset per line');
    const visible = strip(line);
    assert.equal([...visible].length, 41);
    assert.match(visible, /^[ \u2584]+$/);
  }
  assert.ok(r.lines.some((l) => l.includes('38;5;16') || l.includes('38;5;231')), 'a foreground colour for the lower half of a block');
});

test('S135 S201 decoding the lines back (background = upper module, foreground of a lower half block = lower module, dark = code 16) gives the modules inside an all-light margin', () => {
  const r = renderQr(SAMPLE, { rows: 60, columns: 120 });
  const m = qrModules(SAMPLE);
  const n = m.length; const mg = r.margin; const size = n + 2 * mg;
  const { modules: grid, problems } = parseRendering(r.lines);
  assert.deepEqual(problems, []);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const inside = y >= mg && y < mg + n && x >= mg && x < mg + n;
    assert.equal(grid[y][x], inside ? m[y - mg][x - mg] : false, `module ${x},${y}`);
  }
});

test('S138 the rendered output never contains the payload text, the address or the secret characters', () => {
  const r = renderQr(SAMPLE, { rows: 60, columns: 120 });
  const all = r.lines.join('\n');
  assert.ok(!all.includes('STOW1') && !all.includes(SAMPLE.split('|')[1]) && !all.includes(SAMPLE.split('|')[2]) && !all.includes(SAMPLE.split('|')[3]));
});

test('S135 a too-small result carries no line either', () => {
  const r = renderQr(SAMPLE, { rows: 10, columns: 10 });
  assert.equal(r.lines, undefined);
});
