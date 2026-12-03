// Group "helper": lane T3 round C6 (spec-link S215; decisions drafts/v200-t3-computer.md C6; audit gaps G12 and G13).
// (a) `initialize` is answered with the protocol version the client asked for when it is one of 2024-11-05, 2025-03-26, 2025-06-18,
//     2025-11-25, else with the newest (2025-11-25). Nothing else of the answer changes, and the phone still gets 2025-11-25.
// (b) A `tools/call` whose client gives up (notifications/cancelled, or stdin closed) ends ALL waits of that call: the request is forgotten
//     (a late answer of the phone is not written), a dial in progress is aborted when no other call needs it, and no timer is left.
// (c) DEVELOPING.md tells the longest wait of a call before an answer and the known time-outs of the clients.
//
// Why it works: (a) is a property over 400 random values next to the four literals; (b) looks at the bytes the AI really receives, at
// the abort signal of the dial and at the fake clock's pending timers, with a second call that is NOT cancelled to prove that the
// helper did not just stop answering; (c) computes the number from the constants file, so a doc that disagrees with the code fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RunSession } from '../../src/session.mjs';
import { C } from '../../src/constants.mjs';
import { AI_INSTRUCTIONS } from '../../src/texts.mjs';
import { FakeLink } from './support/link.mjs';
import { makeDeps, FakeStore, TOOL_FIXTURE } from './support/misc.mjs';
import { makeRecord, flush, prng } from './support/util.mjs';

const REC = makeRecord('v200-c6');
const NEWEST = '2025-11-25';
const KNOWN = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];

function harness(o = {}) {
  const w = makeDeps({ deps: { toolsJson: structuredClone(TOOL_FIXTURE) } });
  const connects = [];
  const links = [];
  const connect = (copts) => {
    connects.push(copts);
    if (o.connect) return o.connect(copts, connects.length);
    const link = new FakeLink({});
    links.push(link);
    return Promise.resolve(link);
  };
  const session = new RunSession({ deps: w.deps, store: new FakeStore([REC]), pairing: REC, version: '0.1.0', connect });
  return { ...w, session, connects, links, ai: (obj) => session.feed(Buffer.from(`${JSON.stringify(obj)}\n`)), raw: (s) => session.feed(Buffer.from(s)), out: () => w.stdout.lines().map((l) => JSON.parse(l)) };
}
const INIT = (id, protocolVersion, withParams = true) => ({ jsonrpc: '2.0', id, method: 'initialize', ...(withParams ? { params: { protocolVersion, capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.0' } } } : {}) });
const CALL = (id, name = 'list_dir') => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: { path: '/' } } });
const CANCEL = (requestId) => ({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId, reason: 'user' } });
const OK = (id) => JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'ok' }], isError: false } });

// ================================================================ (a) the version of initialize

test('S215 initialize answers with the version the client asked for, for each of the four known versions', async () => {
  for (const [i, v] of KNOWN.entries()) {
    const h = harness();
    h.ai(INIT(i, v));
    await flush();
    const [m] = h.out();
    assert.equal(m.id, i);
    assert.equal(m.result.protocolVersion, v, v);
    assert.deepEqual(m.result.capabilities, { tools: {} });
    assert.deepEqual(m.result.serverInfo, { name: 'stow', version: '0.1.0' });
    assert.equal(m.result.instructions, AI_INSTRUCTIONS, 'the rest of the answer is the same for every version');
  }
});

test('S215 any other value gets the newest version (400 random values: another date, a newer date, text, a number, null, an object, a missing field)', async () => {
  const next = prng(20261201);
  const pick = (list) => list[Math.floor(next() * list.length)];
  const digits = (n) => Array.from({ length: n }, () => Math.floor(next() * 10)).join('');
  const make = () => pick([
    () => `20${digits(2)}-${digits(2)}-${digits(2)}`,
    () => `${2025 + Math.floor(next() * 5)}-0${1 + Math.floor(next() * 9)}-1${Math.floor(next() * 9)}`,
    () => `${pick(KNOWN)} `, () => ` ${pick(KNOWN)}`, () => pick(KNOWN).toUpperCase().replace('-', '/'), () => pick(KNOWN).slice(0, 7),
    () => digits(1 + Math.floor(next() * 12)), () => pick(['', 'latest', 'draft', '1', '2025', 'DRAFT-2026-v1']),
    () => Math.floor(next() * 1e6), () => null, () => true, () => ({ v: pick(KNOWN) }), () => [pick(KNOWN)], () => undefined,
  ])();
  for (let i = 0; i < 400; i++) {
    const asked = make();
    if (typeof asked === 'string' && KNOWN.includes(asked)) continue;
    const h = harness();
    h.ai(INIT(i, asked));
    await flush(2);
    assert.equal(h.out()[0].result.protocolVersion, NEWEST, JSON.stringify(asked));
  }
  const h = harness();
  h.ai(INIT(1, undefined, false));
  await flush(2);
  assert.equal(h.out()[0].result.protocolVersion, NEWEST, 'no params at all');
});

test('S215 the phone still gets the newest version in the replayed initialize, whatever the client asked for', async () => {
  for (const v of ['2024-11-05', '2025-03-26']) {
    const h = harness();
    h.ai(INIT(0, v)); h.ai(CALL(1));
    await flush();
    const init = h.links[0].json().find((j) => j.method === 'initialize');
    assert.equal(init.params.protocolVersion, NEWEST, v);
  }
});

// ================================================================ (b) a client that gives up ends all waits

/** A session with the link up and one call answered, so that the next calls are sent to the phone at once. */
async function up(h) {
  h.ai(INIT(0, NEWEST)); h.ai({ jsonrpc: '2.0', method: 'notifications/initialized' }); h.ai(CALL(1));
  await flush();
  h.links[0].emitLine(OK(1));
  await flush();
  h.stdout.clear();
  return h.links[0];
}

test('S215 a call on the phone that the client cancels: the cancel goes on, and a late answer of the phone is NOT written', async () => {
  const h = harness();
  const link = await up(h);
  h.ai(CALL(2));
  await flush();
  link.sent.length = 0;
  h.ai(CANCEL(2));
  await flush();
  assert.equal(link.json().filter((j) => j.method === 'notifications/cancelled').length, 1, 'the phone is told');
  link.emitLine(OK(2));
  await flush();
  assert.deepEqual(h.out().filter((m) => m.id === 2), [], 'the client gave up: it receives nothing for id 2');
  assert.equal(h.stdout.text(), '');
});

test('S215 after that cancel the link stays and the next call is answered (the helper did not just go silent)', async () => {
  const h = harness();
  const link = await up(h);
  h.ai(CALL(2)); await flush();
  h.ai(CANCEL(2)); await flush();
  h.ai(CALL(3)); await flush();
  link.emitLine(OK(3));
  await flush();
  assert.deepEqual(h.out().map((m) => m.id), [3]);
  assert.equal(h.connects.length, 1, 'no new dial');
  assert.equal(link.closed, false);
});

test('S215 the cancelled call leaves no wait behind: after the longest wait of a call no error and no text for it is written, and the id may be used again by the client', async () => {
  const h = harness();
  const link = await up(h);
  h.ai(CALL(2)); await flush();
  h.ai(CANCEL(2)); await flush();
  await h.clock.run(C.requestClockMs + C.readyWaitApprovalMs + 1000);
  assert.deepEqual(h.out().filter((m) => m.id === 2), []);
  h.ai(CALL(2)); await flush();
  assert.equal(link.calls().filter((c) => c.id === 2).length, 2, 'the id 2 was sent again: the first use is forgotten');
});

test('S215 a call that waits for the dial: cancelled, the dial is aborted when no other call needs it; with a second call waiting it is not', async () => {
  const signals = [];
  const never = (copts) => new Promise((_resolve, reject) => { signals.push(copts.signal); copts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'dial_closed' }))); });
  const h = harness({ connect: never });
  h.ai(INIT(0, NEWEST)); h.ai(CALL(1)); h.ai(CALL(2));
  await flush();
  assert.equal(signals.length, 1, 'one dial for both calls');
  h.ai(CANCEL(1)); await flush();
  assert.equal(signals[0].aborted, false, 'call 2 still needs the dial');
  h.ai(CANCEL(2)); await flush();
  assert.equal(signals[0].aborted, true, 'nobody waits any more: the dial ends');
  assert.deepEqual(h.out().filter((m) => m.id === 1 || m.id === 2), [], 'no reply for a call that was cancelled');
  assert.equal(h.clock.pending(), 0);
});

test('S215 stdin closed with a call waiting for the dial: the dial is aborted, the session ends with exit code 0 at once, nothing is written and no timer is left', async () => {
  const signals = [];
  const h = harness({ connect: (copts) => new Promise((_r, reject) => { signals.push(copts.signal); copts.signal.addEventListener('abort', () => reject(new Error('aborted'))); }) });
  h.ai(INIT(0, NEWEST)); h.ai(CALL(1));
  await flush();
  h.stdout.clear();
  h.session.end();
  assert.equal(await h.session.done, 0);
  assert.equal(signals[0].aborted, true);
  await h.clock.run(C.idleLinkCloseMs + 1000);
  assert.equal(h.stdout.text(), '');
  assert.equal(h.clock.pending(), 0);
});

test('S215 stdin closed with a call on the phone: the link is closed, the session ends, a late answer is not written, no timer is left', async () => {
  const h = harness();
  const link = await up(h);
  h.ai(CALL(2)); await flush();
  h.session.end();
  assert.equal(await h.session.done, 0);
  assert.equal(link.closed, true);
  link.emitLine(OK(2));
  await h.clock.run(C.idleLinkCloseMs + 1000);
  assert.equal(h.stdout.text(), '');
  assert.equal(h.clock.pending(), 0);
});

// ================================================================ (c) the doc

test('S215 DEVELOPING.md has a section on waits and client time-outs: the longest wait from the constants, and the known time-outs', () => {
  const doc = readFileSync(new URL('../../DEVELOPING.md', import.meta.url), 'utf8');
  const at = doc.indexOf('## Waits and client time-outs');
  assert.ok(at >= 0, 'the section has this heading');
  const section = doc.slice(at, doc.indexOf('\n## ', at + 5) < 0 ? undefined : doc.indexOf('\n## ', at + 5));
  const longest = Math.round((C.requestClockMs + C.readyWaitApprovalMs) / 1000);
  assert.ok(section.includes(`${longest} seconds`), `the longest wait of a call before an answer is ${longest} seconds (the dial ${C.requestClockMs / 1000} s plus the wait for the tap ${C.readyWaitApprovalMs / 1000} s)`);
  for (const word of ['requestClockMs', 'readyWaitApprovalMs', 'MCP_TOOL_TIMEOUT', 'MCP_TIMEOUT', 'tool_timeout_sec', 'startup_timeout_sec', 'TypeScript SDK', 'Claude Desktop', '60 seconds', '10 seconds', 'cancel']) {
    assert.ok(section.includes(word), `the section names ${word}`);
  }
});
