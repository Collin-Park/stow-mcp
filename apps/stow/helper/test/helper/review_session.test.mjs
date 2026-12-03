// Group "helper": checker v1.5, a running `run` and a pairing that was removed (spec S183). Written from review finding F7 (protocol):
// `stow-mcp remove` deleted the pairing and its key, but a `run` process that was already up kept the key in memory and kept
// dialing the phone with it, because the store's "unknown_id" answers were swallowed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RunSession } from '../../src/session.mjs';
import { TEXTS } from '../../src/texts.mjs';
import { FakeLink } from './support/link.mjs';
import { makeDeps, FakeStore } from './support/misc.mjs';
import { makeRecord, flush } from './support/util.mjs';

const W = (id) => TEXTS[id].wording.replaceAll('{package}', 'stow-mcp@0.1.0'); // v1.9.1 (S196): the texts that name the exact line hold {package}
const REC = makeRecord('f7');
const INIT = (id = 0) => ({ jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.0' } } });
const CALL = (id) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'list_dir', arguments: { path: '/' } } });

function harness() {
  const w = makeDeps();
  const connects = [];
  const links = [];
  const connect = (copts) => { connects.push(copts); const link = new FakeLink({}); links.push(link); return Promise.resolve(link); };
  const store = new FakeStore([REC]);
  const session = new RunSession({ deps: w.deps, store, pairing: REC, version: '0.1.0', connect });
  return { ...w, session, store, connects, links, ai: (o) => session.feed(Buffer.from(`${JSON.stringify(o)}\n`)), out: () => w.stdout.lines().map((l) => JSON.parse(l)) };
}

test('S183 a pairing that the store no longer knows ends the link: it is closed, run.removed is printed, later calls get ai.phone_removed and nothing is dialed again', async () => {
  const h = harness();
  h.store.throwUnknown = true; // `stow-mcp remove` ran in another terminal: the file and the key are gone
  h.ai(INIT(0)); h.ai(CALL(1));
  await flush();
  assert.equal(h.links[0]?.closed, true, 'the link that was made with the removed key is closed');
  assert.ok(h.stderr.text().includes('This phone removed this computer'), h.stderr.text());
  h.ai(CALL(2));
  await flush();
  assert.equal(h.connects.length, 1, 'no second dial with the removed key');
  assert.deepEqual(h.out().filter((m) => m.id === 2), [{ jsonrpc: '2.0', id: 2, error: { code: -32000, message: W('ai.phone_removed') } }]);
});
