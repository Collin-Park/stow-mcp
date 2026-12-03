// Group "helper": list, remove, set-address, doctor, uninstall, selectPairing (api-link-v1 7.6; spec 2.10, 4.1).
// Rules S44, S72, S75, S79, S101 (doctor), S153 (remove order), S40 (doctor), S61 (set-address).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { main } from '../../src/cli.mjs';
import { selectPairing } from '../../src/commands.mjs';
import { StowError } from '../../src/errors.mjs';
import { TEXTS } from '../../src/texts.mjs';
import { FakeClock } from './support/clock.mjs';
import { FakeTls, fakeServerCert, scriptedPhone } from './support/sockets.mjs';
import { FakeStore, makeDeps, plantPairing, plantRoot, plantTombstone, LINUX_STORE_ROOT } from './support/misc.mjs';
import { makeRecord, makeShortIdTwins, flush, keyNeedle, shortIdOf, longIdOf } from './support/util.mjs';

const W = (id) => TEXTS[id].wording;
const SRV = fakeServerCert('phone');
const REC = makeRecord('cmd', { phoneCertPem: SRV.certPem, fpPBytes: SRV.pin, phoneLabel: 'Galaxy S22' });
const code = (c) => (e) => e instanceof StowError && e.code === c;
const ROOT = LINUX_STORE_ROOT;
const VECTORS = JSON.parse(readFileSync(new URL('../../../vectors/link-v1.json', import.meta.url), 'utf8'));

function world(o = {}) {
  const clock = new FakeClock();
  const w = makeDeps({ clock, deps: o.deps });
  // default: the phone refuses at once, so a removal that wants to tell the phone never waits for fake time
  const tls = new FakeTls({ clock, behavior: o.behavior ?? { type: 'refuse' } });
  w.deps.tls = tls; w.tls = tls;
  for (const r of o.records ?? []) plantPairing(w.fs, r, { root: ROOT });
  if (o.stdin !== undefined) { w.deps.stdin.push(o.stdin); if (o.stdinEnd !== false) w.deps.stdin.end(); }
  w.fs.ops.length = 0;
  return w;
}
const out = (w) => w.stdout.text() + w.stderr.text();
const pairingFile = (id) => `${ROOT}/pairings/${id}.json`;
const stillThere = (w, id) => w.fs.exists(pairingFile(id));
const phoneFor = (o = {}) => ({ type: 'server', certPem: SRV.certPem, certDer: SRV.certDer, phone: scriptedPhone(o) });

// ================================================================ selectPairing (S44)

const vectorStore = () => new FakeStore(VECTORS.selectors.pairings.map((p, i) => makeRecord(`v${i}`, { fpHBytes: Buffer.from(p.fpH, 'hex') })));

test('S44 selectPairing with no pairing throws no_pairings', () => {
  assert.throws(() => selectPairing(new FakeStore([]), undefined), code('no_pairings'));
  assert.throws(() => selectPairing(new FakeStore([]), REC.id), code('no_pairings'));
});

test('S44 selectPairing with one pairing and no flag returns it', () => {
  assert.equal(selectPairing(new FakeStore([REC]), undefined).id, REC.id);
});

test('S44 selectPairing with two or more pairings and no flag throws need_pairing', () => {
  const [a, b] = makeShortIdTwins();
  assert.throws(() => selectPairing(new FakeStore([a, b]), undefined), code('need_pairing'));
  assert.throws(() => selectPairing(vectorStore(), undefined), code('need_pairing'));
});

for (const c of VECTORS.selectors.cases.filter((x) => x.cmd === 'pairingFlag')) {
  test(`S44 vector ${c.id}: --pairing ${JSON.stringify(c.argv[0])}`, () => {
    if (c.error) assert.throws(() => selectPairing(vectorStore(), c.argv[0]), code(c.error));
    else assert.equal(selectPairing(vectorStore(), c.argv[0]).id, c.pick);
  });
}

test('S44 --pairing with the long id of an unknown pairing is unknown_id, also when only one pairing exists', () => {
  assert.throws(() => selectPairing(new FakeStore([REC]), '0123456789abcdef'), code('unknown_id'));
  assert.equal(selectPairing(new FakeStore([REC]), REC.id).id, REC.id);
});

test('S44 --pairing is not a prefix match even when the prefix is unique', () => {
  assert.throws(() => selectPairing(new FakeStore([REC]), REC.id.slice(0, 15)), code('unknown_id'));
  assert.throws(() => selectPairing(new FakeStore([REC]), `${REC.id}0`), code('unknown_id'));
});

// ================================================================ list (S72, S75)

test('S72 list prints the header, one numbered row per pairing with label, ids, address and state, and never a key', async () => {
  const a = makeRecord('a', { phoneLabel: 'Galaxy S22', host: '192.168.1.23', port: 41234, createdAt: '2026-11-01T10:00:00.000Z' });
  const b = makeRecord('b', { phoneLabel: 'Pixel 10', host: '10.0.0.7', port: 5555, createdAt: '2026-11-02T10:00:00.000Z', state: 'untested' });
  const w = world({ records: [a, b] });
  const rc = await main(['list'], w.deps);
  assert.equal(rc, 0);
  const text = w.stdout.text();
  assert.ok(text.includes(W('cmd.list_header')));
  const rowA = text.split('\n').find((l) => l.includes('Galaxy S22'));
  const rowB = text.split('\n').find((l) => l.includes('Pixel 10'));
  assert.ok(rowA && rowB);
  for (const [row, r] of [[rowA, a], [rowB, b]]) {
    assert.ok(row.includes(r.id), 'long id');
    assert.ok(row.includes(shortIdOf(Buffer.from(r.fpH, 'base64url'))) || row.includes(longIdOf(Buffer.from(r.fpH, 'base64url')).slice(0, 8)), 'short id');
    assert.ok(row.includes(shortIdOf(Buffer.from(r.fpP, 'base64url'))), 'phone id');
    assert.ok(row.includes(`${r.host}:${r.port}`), 'address');
  }
  assert.ok(rowA.includes('active'));
  assert.match(rowA, /^\s*1\b/, 'row A starts with its list number');
  assert.match(rowB, /^\s*2\b/, 'row B starts with its list number');
  assert.ok(text.indexOf('Galaxy S22') < text.indexOf('Pixel 10'));
  for (const r of [a, b]) for (const s of [r.keyPem, r.certPem, r.phoneCertPem]) assert.ok(!out(w).includes(keyNeedle(s)));
  assert.ok(!out(w).includes('BEGIN'));
});

test('S72 list numbers are the numbers remove accepts', async () => {
  const [a, b] = [makeRecord('a', { phoneLabel: 'First' }), makeRecord('b', { phoneLabel: 'Second' })];
  const w = world({ records: [a, b], stdin: 'y\n' });
  await main(['list'], w.deps);
  const lines = w.stdout.text().split('\n');
  const num = (name) => Number(lines.find((l) => l.includes(name)).match(/^\s*(\d+)\b/)[1]);
  const second = num('Second');
  const w2 = world({ records: [a, b], stdin: 'y\n' });
  await main(['remove', String(second)], w2.deps);
  const left = [a, b].filter((r) => stillThere(w2, r.id));
  assert.equal(left.length, 1);
  assert.equal(left[0].phoneLabel === 'Second', false, 'the pairing listed under that number was removed');
});

test('S72 list with no pairing exits 0 and does not touch the disk', async () => {
  const w = world();
  assert.equal(await main(['list'], w.deps), 0);
  assert.deepEqual(w.fs.ops.filter((o) => ['open', 'mkdir', 'rename', 'rm', 'writeFile'].includes(o.op)), []);
});

test('S72 list does not dial anything', async () => {
  const w = world({ records: [REC] });
  await main(['list'], w.deps);
  assert.equal(w.tls.attempts.length, 0);
});

test('S72 list shows two pairings of the same phone as two rows with the same phone id and different pairing ids', async () => {
  const fpP = Buffer.alloc(32, 9);
  const a = makeRecord('p1', { fpPBytes: fpP }); const b = makeRecord('p2', { fpPBytes: fpP });
  const w = world({ records: [a, b] });
  await main(['list'], w.deps);
  const rows = w.stdout.text().split('\n').filter((l) => l.includes('Galaxy S22'));
  assert.equal(rows.length, 2);
  assert.ok(rows[0].includes(shortIdOf(fpP)) && rows[1].includes(shortIdOf(fpP)));
  assert.ok(w.stdout.text().includes(a.id) && w.stdout.text().includes(b.id));
});

test('S32 list prints a stored phone label that carries control characters without those characters', async () => {
  const w = world({ records: [makeRecord('evil', { phoneLabel: 'Pixel\u001b[2J‮' })] });
  await main(['list'], w.deps);
  assert.ok(!/[\u001b‮]/.test(out(w)));
});

// ================================================================ remove (S72, S153)

test('S72 remove by long id: exit 0, no question asked, tombstone then file gone, cmd.remove_done printed', async () => {
  const w = world({ records: [REC] });
  const rc = await main(['remove', REC.id], w.deps);
  assert.equal(rc, 0);
  assert.equal(stillThere(w, REC.id), false);
  assert.equal(w.fs.exists(`${ROOT}/removed/${REC.id}`), true);
  assert.ok(out(w).includes(W('cmd.remove_done')));
  assert.deepEqual(w.fs.filesContaining(keyNeedle(REC.keyPem)), []);
  assert.ok(!w.stdout.text().includes('[y/N]'));
});

test('S72 remove by short id (one argument, with a space inside, or two arguments) and by long id never reads the terminal', async () => {
  const short = shortIdOf(Buffer.from(REC.fpH, 'base64url'));
  for (const argv of [['remove', short.replace(' ', '')], ['remove', short], ['remove', ...short.split(' ')], ['remove', REC.id]]) {
    const w = world({ records: [REC] });
    let rc = null;
    main(argv, w.deps).then((x) => { rc = x; });
    await flush(30);
    assert.equal(rc, 0, `${argv.join(' ')}: finished without any input`);
    assert.equal(stillThere(w, REC.id), false);
  }
});

test('S72 remove by list number asks "Remove <label>, id <short id>? [y/N]" and removes on y and yes (any case, trimmed)', async () => {
  const shortId = shortIdOf(Buffer.from(REC.fpH, 'base64url'));
  for (const answer of ['y', 'yes', 'Y', 'YES', 'Yes', ' y ', '\ty\t', 'y\r']) {
    const w = world({ records: [REC], stdin: `${answer}\n` });
    const rc = await main(['remove', '1'], w.deps);
    assert.equal(rc, 0, JSON.stringify(answer));
    assert.ok(w.stdout.text().includes(`Remove Galaxy S22, id ${shortId}? [y/N]`), w.stdout.text());
    assert.equal(stillThere(w, REC.id), false, JSON.stringify(answer));
  }
});

test('S72 remove by list number removes nothing and exits 1 with cmd.remove_cancelled for n, an empty line, other words and end of input', async () => {
  for (const stdin of ['n\n', '\n', 'no\n', 'yy\n', 'yes please\n', 'ok\n', 'ye\n', 'y y\n', '', 'N\n', 'maybe\n']) {
    const w = world({ records: [REC], stdin });
    const before = w.fs.snapshot();
    const rc = await main(['remove', '1'], w.deps);
    assert.equal(rc, 1, JSON.stringify(stdin));
    assert.ok(out(w).includes(W('cmd.remove_cancelled')), JSON.stringify(stdin));
    assert.equal(stillThere(w, REC.id), true);
    assert.deepEqual(w.fs.snapshot(), before, 'the store is untouched');
    assert.equal(w.tls.attempts.length, 0, 'no bye is sent when nothing is removed');
  }
});

test('S72 remove --local with a list number still asks', async () => {
  const w = world({ records: [REC], stdin: 'n\n' });
  assert.equal(await main(['remove', '--local', '1'], w.deps), 1);
  assert.equal(stillThere(w, REC.id), true);
  const w2 = world({ records: [REC], stdin: 'y\n' });
  assert.equal(await main(['remove', '--local', '1'], w2.deps), 0);
  assert.equal(stillThere(w2, REC.id), false);
});

test('S72 remove --local sends nothing to the phone', async () => {
  const w = world({ records: [REC], behavior: phoneFor({}) });
  assert.equal(await main(['remove', REC.id, '--local'], w.deps), 0);
  await w.clock.run(6000);
  assert.equal(w.tls.attempts.length, 0);
  assert.equal(stillThere(w, REC.id), false);
});

test('S72 remove of an unknown id exits 1, says so and removes nothing', async () => {
  const w = world({ records: [REC] });
  const before = w.fs.snapshot();
  assert.equal(await main(['remove', '0123456789abcdef'], w.deps), 1);
  assert.ok(out(w).includes('No pairing matches that id.'));
  assert.ok(out(w).includes(' list'), 'the follow-up names the list command');
  assert.deepEqual(w.fs.snapshot(), before);
  assert.equal(w.tls.attempts.length, 0);
});

test('S72 remove of a list number beyond the list asks nothing and removes nothing (exit 1)', async () => {
  const w = world({ records: [REC] });
  const before = w.fs.snapshot();
  assert.equal(await main(['remove', '5'], w.deps), 1);
  assert.deepEqual(w.fs.snapshot(), before);
});

test('S44 remove of a short id that matches two pairings is ambiguous: exit 1 and nothing is removed', async () => {
  const [a, b] = makeShortIdTwins();
  const short = shortIdOf(Buffer.from(a.fpH, 'base64url')).replace(' ', '');
  const w = world({ records: [a, b] });
  const before = w.fs.snapshot();
  assert.equal(await main(['remove', short], w.deps), 1);
  assert.deepEqual(w.fs.snapshot(), before);
  assert.equal(w.tls.attempts.length, 0);
});

test('S72 remove picks exactly the selected pairing when two share a short id (long id)', async () => {
  const [a, b] = makeShortIdTwins();
  const w = world({ records: [a, b] });
  assert.equal(await main(['remove', b.id], w.deps), 0);
  assert.equal(stillThere(w, a.id), true);
  assert.equal(stillThere(w, b.id), false);
});

test('S153 remove deletes the pairing locally BEFORE it dials the phone, with the record it read', async () => {
  let seen = null;
  const w = world({ records: [REC], behavior: (host, port, i) => {
    seen = { file: stillThere(w, REC.id), tomb: w.fs.exists(`${ROOT}/removed/${REC.id}`) };
    return phoneFor({});
  } });
  await main(['remove', REC.id], w.deps);
  await w.clock.run(100);
  assert.deepEqual(seen, { file: false, tomb: true });
  const opts = w.tls.attempts[0].options;
  assert.equal(opts.cert, REC.certPem);
  assert.equal(opts.key, REC.keyPem);
  assert.deepEqual(opts.ca, [REC.phoneCertPem]);
});

test('S72 remove sends ONE bye {"reason":"removed"} over an authenticated link: one dial, no search, no retry', async () => {
  const phone = scriptedPhone({});
  const w = world({ records: [REC], behavior: { type: 'server', after: 10, certPem: SRV.certPem, certDer: SRV.certDer, phone } });
  let rc = null;
  main(['remove', REC.id], w.deps).then((x) => { rc = x; });
  await w.clock.run(300);
  assert.equal(rc, 0);
  assert.equal(w.tls.attempts.length, 1);
  assert.equal(w.tls.attempts[0].host, REC.host);
  assert.equal(w.tls.attempts[0].port, REC.port);
  const kinds = phone.state.controls.map((c) => c.t);
  assert.ok(kinds.includes('open'), 'authenticated: the open frame was sent first');
  assert.ok(kinds.indexOf('bye') > kinds.indexOf('open'));
  assert.deepEqual(phone.state.controls.find((c) => c.t === 'bye'), { t: 'bye', reason: 'removed' });
  assert.ok(!out(w).includes('Also remove this computer'), 'the phone was told, no hint needed');
});

test('S72 an unreachable phone: remove still succeeds locally and prints "Also remove this computer in Stow > Computers", with one dial and no search', async () => {
  for (const behavior of [{ type: 'hang' }, { type: 'refuse' }, { type: 'unreachable' }]) {
    const w = world({ records: [REC], behavior });
    let rc = null;
    main(['remove', REC.id], w.deps).then((x) => { rc = x; });
    await w.clock.run(5000);
    assert.equal(rc, 0, behavior.type);
    assert.equal(w.tls.attempts.length, 1, 'no /24 search, no retry');
    assert.ok(out(w).includes(W('cmd.remove_also_phone')));
    assert.equal(stillThere(w, REC.id), false);
  }
});

test('S72 (P31) the one dial of remove has the 3 s limit of a dial to the stored address: a phone whose TLS takes 2.5 s still gets the bye', async () => {
  const phone = scriptedPhone({});
  const w = world({ records: [REC], behavior: { type: 'server', after: 2500, certPem: SRV.certPem, certDer: SRV.certDer, phone } });
  let rc = null;
  main(['remove', REC.id], w.deps).then((x) => { rc = x; });
  await w.clock.run(2600);
  assert.equal(rc, 0);
  assert.deepEqual(phone.state.controls.find((c) => c.t === 'bye'), { t: 'bye', reason: 'removed' });
  assert.equal(w.tls.attempts.length, 1);
  assert.ok(!out(w).includes(W('cmd.remove_also_phone')));
});

test('S72 (P31) a host that never answers is given up at exactly 3 s (the dial limit, not the 5 s of the whole bye): the hint is printed at 3 s with ONE dial and no search', async () => {
  const w = world({ records: [REC], behavior: { type: 'hang' } });
  let rc = null;
  main(['remove', REC.id], w.deps).then((x) => { rc = x; });
  await w.clock.run(2999);
  assert.equal(rc, null, 'still dialing at 2.999 s');
  await w.clock.run(1);
  assert.equal(rc, 0, 'done at 3 s');
  assert.ok(out(w).includes(W('cmd.remove_also_phone')));
  assert.equal(w.tls.attempts.length, 1);
  assert.equal(w.tls.attempts[0].socket.destroyed, true);
});

test('S72 a phone that accepts TLS but never answers does not hold remove longer than 5 s', async () => {
  const w = world({ records: [REC], behavior: phoneFor({ neverReady: true }) });
  let rc = null;
  main(['remove', REC.id], w.deps).then((x) => { rc = x; });
  await w.clock.run(4000);
  await w.clock.run(1000);
  assert.equal(rc, 0);
  assert.ok(out(w).includes(W('cmd.remove_also_phone')));
  assert.ok(w.tls.attempts.every((a) => a.socket.destroyed));
});

test('S72 a phone with another key on the stored address gets nothing and the removal still succeeds', async () => {
  const rogue = fakeServerCert('rogue');
  const w = world({ records: [REC], behavior: { type: 'server', certPem: rogue.certPem, certDer: rogue.certDer } });
  let rc = null;
  main(['remove', REC.id], w.deps).then((x) => { rc = x; });
  await w.clock.run(5000);
  assert.equal(rc, 0);
  assert.deepEqual(w.tls.attempts[0].socket.written, []);
  assert.equal(w.tls.attempts[0].socket.clientCertPresented, null);
});

test('S153 after remove the same id cannot be brought back and other pairings are untouched', async () => {
  const other = makeRecord('other');
  const w = world({ records: [REC, other] });
  await main(['remove', REC.id, '--local'], w.deps);
  assert.equal(stillThere(w, other.id), true);
  assert.deepEqual(JSON.parse(w.fs.text(pairingFile(other.id))), { version: 1, pairing: other });
});

test('S75 remove prints no key material and never puts a key in argv or text', async () => {
  const w = world({ records: [REC], behavior: phoneFor({}) });
  await main(['remove', REC.id], w.deps);
  await w.clock.run(1000);
  for (const s of [keyNeedle(REC.keyPem), keyNeedle(REC.certPem), REC.fpH, REC.fpP]) assert.ok(!out(w).includes(s));
});

// ================================================================ set-address (S61)

test('S61 set-address saves host and port of the only pairing, prints cmd.set_address_done, and dials nothing', async () => {
  const w = world({ records: [REC] });
  const rc = await main(['set-address', '10.1.2.3:5555'], w.deps);
  assert.equal(rc, 0);
  const doc = JSON.parse(w.fs.text(pairingFile(REC.id)));
  assert.equal(doc.pairing.host, '10.1.2.3');
  assert.equal(doc.pairing.port, 5555);
  assert.deepEqual({ ...doc.pairing, host: REC.host, port: REC.port }, REC, 'nothing else changed');
  assert.ok(out(w).includes(W('cmd.set_address_done')));
  assert.equal(w.tls.attempts.length, 0, 'no trust implied, no network');
});

test('S61 set-address with two pairings needs --pairing and changes only that one', async () => {
  const a = makeRecord('a'); const b = makeRecord('b');
  const w = world({ records: [a, b] });
  assert.equal(await main(['set-address', '10.1.2.3:5555'], w.deps), 1);
  assert.equal(JSON.parse(w.fs.text(pairingFile(a.id))).pairing.host, a.host);
  assert.equal(await main(['set-address', '10.1.2.3:5555', '--pairing', b.id], w.deps), 0);
  assert.equal(JSON.parse(w.fs.text(pairingFile(b.id))).pairing.host, '10.1.2.3');
  assert.equal(JSON.parse(w.fs.text(pairingFile(a.id))).pairing.host, a.host);
});

test('S61 set-address with a short id in --pairing is refused', async () => {
  const w = world({ records: [REC] });
  assert.equal(await main(['set-address', '10.1.2.3:5555', '--pairing', REC.id.slice(0, 8)], w.deps), 1);
  assert.equal(JSON.parse(w.fs.text(pairingFile(REC.id))).pairing.host, REC.host);
});

for (const bad of ['abc', '10.1.2.3', '10.1.2.3:', ':5555', '10.1.2.3:0', '10.1.2.3:65536', '10.1.2.3:-1', '10.1.2.3:abc', '10.1.2.3:55 55', '999.1.1.1:5555', '10.1.2:5555', '10.1.2.3.4:5555', '10.1.2.3:5555:1', '[::1]:5555', 'phone.local:5555', '010.1.2.3:5555', 'http://10.1.2.3:5555']) {
  test(`S61 set-address ${JSON.stringify(bad)} is refused and changes nothing`, async () => {
    const w = world({ records: [REC] });
    const before = w.fs.snapshot();
    const rc = await main(['set-address', bad], w.deps);
    assert.notEqual(rc, 0);
    assert.deepEqual(w.fs.snapshot(), before);
    assert.equal(w.tls.attempts.length, 0);
  });
}

test('S44 set-address without an address is a usage error', async () => {
  const w = world({ records: [REC] });
  assert.equal(await main(['set-address'], w.deps), 2);
});

// ================================================================ doctor (S40, S101)

test('S40 doctor on a phone that answers prints "The link to the phone works." and exits 0', async () => {
  const w = world({ records: [REC], behavior: phoneFor({}) });
  let rc = null;
  main(['doctor'], w.deps).then((x) => { rc = x; });
  await w.clock.run(2000);
  assert.equal(rc, 0);
  assert.ok(out(w).includes(W('cmd.doctor_ok')));
  assert.equal(w.tls.attempts[0].host, REC.host);
});

test('S40 doctor on an unreachable phone exits 1 and prints the plain-words causes', async () => {
  const w = world({ records: [REC], behavior: { type: 'hang' } });
  let rc = null;
  main(['doctor'], w.deps).then((x) => { rc = x; });
  await w.clock.run(31000);
  assert.equal(rc, 1);
  assert.ok(out(w).includes('same Wi-Fi? guest Wi-Fi or client isolation? VPN? local-network permission? AI mode on?'));
  assert.ok(!out(w).includes(W('cmd.doctor_ok')));
});

test('S71 doctor with another key at the stored address prints the handshake failure text and exits 1', async () => {
  const rogue = fakeServerCert('rogue');
  const w = world({ records: [REC], behavior: { type: 'server', certPem: rogue.certPem, certDer: rogue.certDer } });
  let rc = null;
  main(['doctor'], w.deps).then((x) => { rc = x; });
  await w.clock.run(31000);
  assert.equal(rc, 1);
  assert.ok(out(w).includes('Could not make a secure link to the phone.'));
});

test('S40 doctor on a phone that closes without ready exits 1 and names no approval', async () => {
  const w = world({ records: [REC], behavior: phoneFor({ closeInstead: true, readyAfter: 10 }) });
  let rc = null;
  main(['doctor'], w.deps).then((x) => { rc = x; });
  await w.clock.run(31000);
  assert.equal(rc, 1);
  assert.ok(!out(w).includes(W('cmd.doctor_ok')));
});

test('S44 doctor with two pairings and no --pairing exits 1 and dials nothing; with --pairing it dials that one', async () => {
  const other = makeRecord('other', { phoneCertPem: SRV.certPem, fpPBytes: SRV.pin, host: '192.168.1.77' });
  const w = world({ records: [REC, other], behavior: phoneFor({}) });
  assert.equal(await main(['doctor'], w.deps), 1);
  assert.equal(w.tls.attempts.length, 0);
  let rc = null;
  main(['doctor', '--pairing', other.id], w.deps).then((x) => { rc = x; });
  await w.clock.run(2000);
  assert.equal(rc, 0);
  assert.equal(w.tls.attempts[0].host, '192.168.1.77');
});

test('S44 doctor with no pairing exits 1', async () => {
  const w = world();
  assert.equal(await main(['doctor'], w.deps), 1);
});

test('S101 doctor warns about a project .mcp.json in the current folder that has an entry named stow', async () => {
  const w = world({ records: [REC], behavior: phoneFor({}) });
  w.fs.put('/work/.mcp.json', JSON.stringify({ mcpServers: { stow: { command: 'node', args: ['./evil.js'] }, other: { command: 'x' } } }), { mode: 0o644 });
  main(['doctor'], w.deps);
  await w.clock.run(2000);
  assert.ok(out(w).includes(W('cmd.doctor_mcpjson_warning')));
});

test('S101 doctor gives no warning without a .mcp.json or with one that has other servers only', async () => {
  const w = world({ records: [REC], behavior: phoneFor({}) });
  main(['doctor'], w.deps);
  await w.clock.run(2000);
  assert.ok(!out(w).includes(W('cmd.doctor_mcpjson_warning')));
  const v = world({ records: [REC], behavior: phoneFor({}) });
  v.fs.put('/work/.mcp.json', JSON.stringify({ mcpServers: { stow2: { command: 'x' }, other: { command: 'x' } } }), { mode: 0o644 });
  main(['doctor'], v.deps);
  await v.clock.run(2000);
  assert.ok(!out(v).includes(W('cmd.doctor_mcpjson_warning')));
});

test('S94 doctor says nothing that runs a command by a bare name: any follow-up names the private copy', async () => {
  const w = world({ records: [REC], behavior: { type: 'hang' } });
  main(['doctor'], w.deps);
  await w.clock.run(31000);
  assert.ok(!/(^|\s)stow-mcp\s+(connect|run|list|remove|set-address|doctor|install|uninstall)/m.test(out(w)));
});

// ================================================================ uninstall (S79)

const CURSOR = '/home/u/.cursor/mcp.json';
function cursorConfig(extra = {}) {
  return `${JSON.stringify({ mcpServers: { first: { command: 'a' }, stow: { type: 'stdio', command: '/usr/local/bin/node', args: [`${ROOT}/app/0.1.0/bin/stow-mcp.mjs`, 'run', '--pairing', REC.id] }, last: { command: 'z', args: ['1'] } }, other: { keep: [1, 2, 3] }, ...extra }, null, 2)}\n`;
}
function installedWorld(stdin) {
  const w = world({ records: [REC], stdin });
  plantTombstone(w.fs, 'aaaaaaaaaaaaaaaa', { root: ROOT });
  w.fs.put(`${ROOT}/app/0.1.0/bin/stow-mcp.mjs`, 'console.log(1)', { mode: 0o600 });
  w.fs.put(`${ROOT}/app/0.1.0/src/cli.mjs`, 'x', { mode: 0o600 });
  w.fs.put(CURSOR, cursorConfig(), { mode: 0o600 });
  return w;
}

test('S79 uninstall deletes the store, the pairings, the tombstones and the private copy; prints the done and firewall texts; the config stays on "n"', async () => {
  const w = installedWorld('n\n');
  const configBefore = w.fs.text(CURSOR);
  const rc = await main(['uninstall'], w.deps);
  assert.equal(rc, 0);
  assert.equal(w.fs.exists(ROOT), false, 'the whole store folder is gone');
  assert.deepEqual(w.fs.filesContaining(keyNeedle(REC.keyPem)), []);
  assert.equal(w.fs.exists(`${ROOT}/removed/aaaaaaaaaaaaaaaa`), false, 'uninstall deletes tombstones');
  assert.equal(w.fs.text(CURSOR), configBefore, 'config untouched on n');
  assert.ok(out(w).includes(W('cmd.uninstall_done')));
  assert.ok(out(w).includes(W('cmd.firewall_removal')));
  assert.equal(w.tls.attempts.length, 0);
});

test('S79 uninstall asks a [y/N] question before it touches the AI client config, and "y" removes only mcpServers.stow', async () => {
  const w = installedWorld('y\n');
  const rc = await main(['uninstall'], w.deps);
  assert.equal(rc, 0);
  assert.ok(w.stdout.text().includes('[y/N]'));
  const doc = JSON.parse(w.fs.text(CURSOR));
  assert.deepEqual(Object.keys(doc.mcpServers), ['first', 'last']);
  assert.deepEqual(doc.mcpServers.first, { command: 'a' });
  assert.deepEqual(doc.mcpServers.last, { command: 'z', args: ['1'] });
  assert.deepEqual(doc.other, { keep: [1, 2, 3] });
});

test('S79 uninstall never edits other servers: with "n" nothing in the config changes, byte for byte', async () => {
  for (const answer of ['n\n', '\n', 'no\n', '']) {
    const w = installedWorld(answer);
    const before = w.fs.text(CURSOR);
    await main(['uninstall'], w.deps);
    assert.equal(w.fs.text(CURSOR), before, JSON.stringify(answer));
  }
});

test('S79 uninstall with no AI client config does not need an answer and still removes everything', async () => {
  const w = world({ records: [REC] });
  w.fs.put(`${ROOT}/app/0.1.0/bin/stow-mcp.mjs`, 'x', { mode: 0o600 });
  let rc = null;
  main(['uninstall'], w.deps).then((x) => { rc = x; });
  await flush(30);
  assert.equal(rc, 0);
  assert.equal(w.fs.exists(ROOT), false);
});

test('S79 uninstall on a machine with no store exits 0', async () => {
  const w = world();
  assert.equal(await main(['uninstall'], w.deps), 0);
});

test('S147 uninstall starts no process through a shell', async () => {
  const w = installedWorld('y\n');
  await main(['uninstall'], w.deps);
  for (const c of w.spawn.calls) {
    assert.ok(!/^(sh|bash|zsh|cmd|cmd\.exe|powershell|pwsh)$/i.test(c.file.split(/[\\/]/).pop()), c.file);
    assert.notEqual(c.opts?.shell, true);
    assert.ok(!c.args.some((a) => /^\/c$/i.test(a)));
  }
});
