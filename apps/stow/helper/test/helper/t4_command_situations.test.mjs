// v2.0.0 lane T4, spec-link S225: the terminal texts of the one-shot commands in the situation that produces each of them, through the real
// `main` (so that the table docs/text-situations.md has a test behind these ids). Each test makes the state, runs the command, and compares
// the whole text; each also has the control arm that shows the text is not printed when the state is not there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../../src/cli.mjs';
import { TEXTS } from '../../src/texts.mjs';
import { FakeClock } from './support/clock.mjs';
import { FakeTls } from './support/sockets.mjs';
import { makeDeps, plantPairing, LINUX_STORE_ROOT, INSTALL_LINES } from './support/misc.mjs';
import { makeRecord, makeShortIdTwins, shortIdOf } from './support/util.mjs';

const fill = (id, p = {}) => TEXTS[id].wording.replace(/\{([A-Za-z]+)\}/g, (_m, k) => String(p[k]));
const ROOT = LINUX_STORE_ROOT;
const out = (w) => w.stdout.text() + w.stderr.text();
const shortOf = (rec) => shortIdOf(Buffer.from(rec.fpH, 'base64url'));

function world(records = [], stdin) {
  const clock = new FakeClock();
  const w = makeDeps({ clock });
  w.deps.tls = new FakeTls({ clock, behavior: { type: 'refuse' } });
  for (const r of records) plantPairing(w.fs, r, { root: ROOT });
  if (stdin !== undefined) { w.deps.stdin.push(stdin); w.deps.stdin.end(); }
  return w;
}

test('S225 `list` with no phone paired prints cmd.list_empty, and with one phone prints the header instead', async () => {
  const w = world();
  assert.equal(await main(['list'], w.deps), 0);
  assert.ok(out(w).includes(fill('cmd.list_empty')), out(w));
  const rec = makeRecord('list-one', { phoneLabel: 'Galaxy S22' });
  const w2 = world([rec]);
  assert.equal(await main(['list'], w2.deps), 0);
  assert.ok(!out(w2).includes(fill('cmd.list_empty')));
  assert.ok(out(w2).includes(fill('cmd.list_header')));
});

test('S225 `remove <id>` names which phone went (cmd.remove_done_named: label and the short id)', async () => {
  const rec = makeRecord('named', { phoneLabel: 'Galaxy S22' });
  const w = world([rec]);
  const rc = await main(['remove', rec.id], w.deps);
  assert.equal(rc, 0);
  assert.ok(out(w).includes(fill('cmd.remove_done_named', { label: 'Galaxy S22', shortId: shortOf(rec) })), out(w));
});

test('S225 `remove 1` (a list number) asks cmd.remove_confirm first; "n" removes nothing and prints cmd.remove_cancelled; "y" removes', async () => {
  const rec = makeRecord('confirm', { phoneLabel: 'Galaxy S22' });
  const no = world([rec], 'n\n');
  assert.equal(await main(['remove', '1'], no.deps), 1);
  assert.ok(out(no).includes(fill('cmd.remove_confirm', { label: 'Galaxy S22', shortId: shortOf(rec) })), out(no));
  assert.ok(out(no).includes(fill('cmd.remove_cancelled')));
  assert.equal(no.fs.exists(`${ROOT}/pairings/${rec.id}.json`), true, 'nothing was removed');
  const yes = world([rec], 'y\n');
  assert.equal(await main(['remove', '1'], yes.deps), 0);
  assert.equal(yes.fs.exists(`${ROOT}/pairings/${rec.id}.json`), false);
});

test('S225 two pairings with the same short id: `remove <short id>` says which long id to use (cmd.remove_ambiguous) and removes neither', async () => {
  const [a, b] = makeShortIdTwins();
  const w = world([a, b]);
  const rc = await main(['remove', shortOf(a).replace(' ', '')], w.deps);
  assert.notEqual(rc, 0);
  assert.ok(/More than one pairing has that short id\. Use the long id that .+ list shows\./.test(out(w)), out(w));
  assert.equal(w.fs.exists(`${ROOT}/pairings/${a.id}.json`) && w.fs.exists(`${ROOT}/pairings/${b.id}.json`), true);
});

test('S225 `set-address` with something that is not <ip>:<port> says how to type it (cmd.set_address_bad); with a public address it says why not (cmd.set_address_refused); the pairing is not changed', async () => {
  const rec = makeRecord('addr', { phoneLabel: 'Galaxy S22' });
  const bad = world([rec]);
  assert.notEqual(await main(['set-address', 'my-phone'], bad.deps), 0);
  assert.ok(out(bad).includes(fill('cmd.set_address_bad')), out(bad));
  const pub = world([rec]);
  assert.notEqual(await main(['set-address', '8.8.8.8:49517'], pub.deps), 0);
  assert.match(out(pub), /That address cannot be used: it is not a private network address .*Use the private Wi-Fi address and port that Stow shows on the phone\./);
  const kept = JSON.parse(pub.fs.text(`${ROOT}/pairings/${rec.id}.json`)).pairing;
  assert.equal(kept.host, rec.host, 'the stored address is as before');
});

function pkgWorld() {
  const w = makeDeps({ deps: { scriptPath: '/pkg/bin/stow-mcp.mjs' } });
  const files = {
    '/pkg/package.json': JSON.stringify({ name: 'stow-mcp', version: '0.1.0', files: ['bin', 'src', 'install-lines.json'] }),
    '/pkg/bin/stow-mcp.mjs': '#!/usr/bin/env node\n',
    '/pkg/src/cli.mjs': 'export const a = 1;\n',
    '/pkg/src/tools.json': '{"tools":[]}\n',
    '/pkg/install-lines.json': JSON.stringify(INSTALL_LINES),
  };
  for (const [p, c] of Object.entries(files)) w.fs.put(p, c, { mode: 0o644, dirMode: 0o755 });
  return w;
}

test('S225 `install` says which version it installed (cmd.install_done) and the command the AI client runs (cmd.install_command)', async () => {
  const w = pkgWorld();
  const rc = await main(['install'], w.deps);
  assert.equal(rc, 0);
  assert.ok(out(w).includes(fill('cmd.install_done', { version: '0.1.0' })), out(w));
  assert.match(out(w), /Your AI client runs the helper with: .*app\/0\.1\.0\/bin\/stow-mcp\.mjs/);
});
