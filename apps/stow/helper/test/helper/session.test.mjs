// Group "helper": RunSession (api-link-v1 7.5, spec 3.4 to 3.7). Rules S52, S53, S57, S58, S64, S66, S71, S80, S103, S146, S150, S151, S156.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RunSession } from '../../src/session.mjs';
import { DialError } from '../../src/dial.mjs';
import { TEXTS, BYE_TEXT, DIAL_ERROR_TEXT } from '../../src/texts.mjs';
import { StowError } from '../../src/errors.mjs';
import { C } from '../../src/constants.mjs';
import { STATUS_TOOL } from '../../src/status_tool.mjs';
import { FakeLink } from './support/link.mjs';
import { makeDeps, FakeStore, TOOL_FIXTURE } from './support/misc.mjs';
import { makeRecord, flush } from './support/util.mjs';

const W = (id) => TEXTS[id].wording.replaceAll('{package}', 'stow-mcp@0.1.0'); // v1.9.1 (S196): the texts that name the exact line hold {package}
const REC = makeRecord('sess');
const CMD_RE = (path) => path;

function harness(o = {}) {
  const w = makeDeps({ deps: { toolsJson: structuredClone(o.toolsJson ?? TOOL_FIXTURE) } });
  const connects = [];
  const links = [];
  let next = o.connect;
  const connect = (copts) => {
    connects.push(copts);
    if (next) return next(copts, connects.length);
    const link = new FakeLink(o.link ?? {});
    if (o.onMcp) link.onMcp = o.onMcp;
    links.push(link);
    return Promise.resolve(link);
  };
  const store = new FakeStore([REC]);
  const session = new RunSession({ deps: w.deps, store, pairing: REC, version: '0.1.0', connect });
  const h = {
    ...w, session, connects, links, store,
    link: () => links[0],
    ai: (obj) => session.feed(Buffer.from(`${JSON.stringify(obj)}\n`)),
    raw: (s) => session.feed(Buffer.isBuffer(s) ? s : Buffer.from(s)),
    out: () => w.stdout.lines().map((l) => JSON.parse(l)),
    outRaw: () => w.stdout.bytes(),
    errText: () => w.stderr.text(),
    setConnect: (fn) => { next = fn; },
  };
  return h;
}
const INIT = (id = 0, extra = {}) => ({ jsonrpc: '2.0', id, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: { roots: { listChanged: true }, sampling: {}, elicitation: {} }, clientInfo: { name: 'claude-code', version: '2.1.0' }, ...extra } });
const CALL = (id, name = 'list_dir', args = { path: '/' }, extra = {}) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args, ...extra } });
const errMsg = (id, code, id2) => ({ jsonrpc: '2.0', id, error: { code, message: W(id2) } });
const statusResult = (id, textId, isError) => ({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: W(textId) }], isError } });
const deferred = () => { let resolve; let reject; const p = new Promise((a, b) => { resolve = a; reject = b; }); return { p, resolve, reject }; };

async function up(h, id = 1) {
  h.ai(INIT(0)); h.ai({ jsonrpc: '2.0', method: 'notifications/initialized' });
  h.ai(CALL(id));
  await flush();
  const link = h.link();
  link.emitLine(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'ok' }], isError: false } }));
  await flush();
  h.stdout.clear();
  return link;
}

// ================================================================ start-up and local answers (S66, S150)

test('S66 a new session opens no link and prints nothing', async () => {
  const h = harness();
  await flush();
  assert.equal(h.connects.length, 0);
  assert.equal(h.stdout.text(), '');
  assert.equal(h.stderr.text(), '');
});

test('S66 initialize is answered locally with protocol 2025-11-25, tools capability and serverInfo stow, with no dial', async () => {
  for (const id of [0, 7, 'init-1']) {
    const h = harness();
    h.ai(INIT(id));
    await flush();
    // P46 (S188): the answer also carries the static `instructions` text; its exact words are pinned in ai_first_calls.test.mjs.
    assert.equal(h.out().length, 1);
    const { instructions, ...rest } = h.out()[0].result;
    assert.equal(typeof instructions, 'string');
    assert.deepEqual({ ...h.out()[0], result: rest }, { jsonrpc: '2.0', id, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'stow', version: '0.1.0' } } });
    assert.equal(h.connects.length, 0);
    assert.equal(h.clock.now(), h.clock.now());
  }
});

test('S66 initialize from a client that asks for a protocol version the helper does not know still gets 2025-11-25 (S215 changed the asked version from 2024-11-05, which is now echoed)', async () => {
  const h = harness();
  h.ai(INIT(1, { protocolVersion: '2099-01-01' }));
  await flush();
  assert.equal(h.out()[0].result.protocolVersion, '2025-11-25');
});

test('S66 notifications/initialized gets no reply', async () => {
  const h = harness();
  h.ai({ jsonrpc: '2.0', method: 'notifications/initialized' });
  await flush();
  assert.equal(h.stdout.text(), '');
  assert.equal(h.connects.length, 0);
});

test('S66 server/discover is answered with -32601 and no data, no dial (legacy answer)', async () => {
  const h = harness();
  h.ai({ jsonrpc: '2.0', id: 3, method: 'server/discover' });
  await flush();
  const [m] = h.out();
  assert.equal(h.out().length, 1);
  assert.equal(m.id, 3); assert.equal(m.error.code, -32601); assert.equal(m.error.data, undefined); assert.equal(m.result, undefined);
  assert.equal(h.connects.length, 0);
});

test('S150 tools/list is answered from the compiled list plus stow_status, with no dial, even when the connect function never resolves', async () => {
  const h = harness({ connect: () => new Promise(() => {}) });
  h.ai({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  await flush();
  assert.equal(h.connects.length, 0);
  assert.deepEqual(h.out(), [{ jsonrpc: '2.0', id: 2, result: { tools: [...TOOL_FIXTURE.tools, STATUS_TOOL] } }]);
});

test('S150 tools/list gives the same tool objects the file holds, key for key, and stow_status last', async () => {
  const toolsJson = { tools: [{ name: 'z_last_alpha', description: 'd1', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }, { name: 'a_first_alpha', title: 'T', description: 'd2', inputSchema: { type: 'object', properties: {} }, outputSchema: { type: 'object' } }] };
  const h = harness({ toolsJson });
  h.ai({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  await flush();
  const [m] = h.out();
  assert.deepEqual(m.result.tools.map((t) => t.name), ['z_last_alpha', 'a_first_alpha', 'stow_status']);
  assert.deepEqual(m.result.tools.slice(0, 2), toolsJson.tools);
  assert.deepEqual(m.result.tools[2], JSON.parse(JSON.stringify(STATUS_TOOL)));
  assert.deepEqual(Object.keys(m.result), ['tools'], 'no nextCursor');
});

test('S150 tools/list never sends anything to a phone and never dials, also after a link is up', async () => {
  const h = harness();
  const link = await up(h);
  link.sent.length = 0;
  h.ai({ jsonrpc: '2.0', id: 50, method: 'tools/list' });
  await flush();
  assert.equal(link.sent.length, 0);
  assert.equal(h.out()[0].result.tools.length, TOOL_FIXTURE.tools.length + 1);
});

test('S66 ping gets {} with no dial', async () => {
  const h = harness();
  h.ai({ jsonrpc: '2.0', id: 'p', method: 'ping' });
  await flush();
  assert.deepEqual(h.out(), [{ jsonrpc: '2.0', id: 'p', result: {} }]);
  assert.equal(h.connects.length, 0);
});

for (const method of ['resources/list', 'resources/read', 'prompts/list', 'logging/setLevel', 'completion/complete', 'sampling/createMessage', 'foo/bar']) {
  test(`S66 ${method} gets -32601, no dial, nothing for the phone`, async () => {
    const h = harness();
    h.ai({ jsonrpc: '2.0', id: 9, method, params: {} });
    await flush();
    assert.deepEqual(h.out(), [{ jsonrpc: '2.0', id: 9, error: { code: -32601, message: 'Method not found' } }]);
    assert.equal(h.connects.length, 0);
  });
}

test('S66 a notification other than initialized and cancelled is dropped: no output, no dial', async () => {
  const h = harness();
  h.ai({ jsonrpc: '2.0', method: 'notifications/roots/list_changed' });
  h.ai({ jsonrpc: '2.0', method: 'notifications/whatever', params: { a: 1 } });
  await flush();
  assert.equal(h.stdout.text(), '');
  assert.equal(h.connects.length, 0);
});

test('S66 both client eras: legacy (initialize, initialized, tools/list) and new (server/discover first, then initialize, tools/list)', async () => {
  const legacy = harness();
  legacy.ai(INIT(0)); legacy.ai({ jsonrpc: '2.0', method: 'notifications/initialized' }); legacy.ai({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  await flush();
  assert.deepEqual(legacy.out().map((m) => m.id), [0, 1]);
  assert.ok(legacy.out().every((m) => m.error === undefined));
  const next = harness();
  next.ai({ jsonrpc: '2.0', id: 'd', method: 'server/discover' }); next.ai(INIT(1)); next.ai({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  await flush();
  assert.deepEqual(next.out().map((m) => [m.id, m.error ? m.error.code : 'ok']), [['d', -32601], [1, 'ok'], [2, 'ok']]);
  assert.equal(legacy.connects.length + next.connects.length, 0);
});

test('S53 stdout carries only valid MCP lines, one JSON object per line', async () => {
  const h = harness();
  h.ai(INIT(0)); h.ai({ jsonrpc: '2.0', id: 1, method: 'tools/list' }); h.ai({ jsonrpc: '2.0', id: 2, method: 'ping' }); h.ai(CALL(3, 'nope'));
  await flush();
  const text = h.stdout.text();
  assert.ok(text.endsWith('\n'));
  for (const l of text.split('\n').filter(Boolean)) { const j = JSON.parse(l); assert.equal(j.jsonrpc, '2.0'); }
  assert.ok(!text.includes('\r'));
});

// ================================================================ unknown tools (S151)

test('S151 a tools/call of an unknown name gets -32602 ai.unknown_tool, never dials and sends the phone nothing', async () => {
  const h = harness();
  h.ai(CALL(4, 'delete_everything'));
  await flush();
  assert.deepEqual(h.out(), [errMsg(4, -32602, 'ai.unknown_tool')]);
  assert.equal(h.connects.length, 0);
});

test('S151 with a link up an unknown tools/call still sends the phone nothing', async () => {
  const h = harness();
  const link = await up(h);
  link.sent.length = 0;
  for (const p of [{ name: 'nope' }, { name: 5 }, {}, { name: 'LIST_DIR' }]) h.ai({ jsonrpc: '2.0', id: Math.floor(Math.random() * 1000) + 100, method: 'tools/call', params: p });
  await flush();
  assert.equal(link.sent.length, 0);
  assert.equal(h.out().length, 4);
  assert.ok(h.out().every((m) => m.error.code === -32602 && m.error.message === W('ai.unknown_tool')));
});

// ================================================================ dial, link-up, relay (S53, S64, S66)

test('S66 the first tools/call of a core tool dials once and then forwards the original line unchanged after the link-up lines', async () => {
  const h = harness();
  h.ai(INIT(0));
  h.ai({ jsonrpc: '2.0', method: 'notifications/initialized' });
  const line = '{"jsonrpc":"2.0",  "id": 5,"method":"tools/call","params":{"name":"list_dir","arguments":{"path":"/DCIM/café \u{1F600}"}}}';
  h.raw(`${line}\n`);
  await flush();
  assert.equal(h.connects.length, 1);
  const link = h.link();
  assert.deepEqual(link.methods(), ['initialize', 'notifications/initialized', 'tools/call']);
  assert.equal(link.sent[2].toString('utf8'), line, 'byte for byte');
  assert.deepEqual(h.out().filter((m) => m.id !== 0), [], 'nothing printed for the call yet');
});

test('S64 the replayed initialize has capabilities {}, keeps clientInfo, uses an id stow-h-<n> and its answer is swallowed', async () => {
  const h = harness();
  h.ai(INIT(0));
  h.ai(CALL(5));
  await flush();
  const link = h.link();
  const init = link.json().find((j) => j.method === 'initialize');
  assert.match(init.id, /^stow-h-\d+$/);
  assert.deepEqual(init.params.capabilities, {});
  assert.deepEqual(init.params.clientInfo, { name: 'claude-code', version: '2.1.0' });
  assert.equal(typeof init.params.protocolVersion, 'string');
  assert.equal(init.jsonrpc, '2.0');
  assert.ok(!h.out().some((m) => typeof m.id === 'string' && m.id.startsWith('stow-h-')), 'the answer to a helper request never reaches stdout');
  assert.equal(h.out().filter((m) => m.id === 5).length, 0);
});

test('S64 a phone that answers the replayed initialize with another protocolVersion ends the request with ai.generic and the link is closed', async () => {
  const h = harness({ link: { initProtocolVersion: '2024-11-05' } });
  h.ai(INIT(0)); h.ai(CALL(5));
  await flush();
  const link = h.link();
  assert.ok(link.closed);
  assert.deepEqual(h.out().filter((m) => m.id === 5), [errMsg(5, -32000, 'ai.generic')]);
  assert.deepEqual(link.methods().filter((m) => m === 'tools/call'), []);
});

test('S53 a result from the phone reaches stdout byte for byte plus one 0x0A', async () => {
  const h = harness();
  const link = await up(h, 1);
  h.ai(CALL(2));
  await flush();
  const line = '{"jsonrpc":"2.0",   "id":2,"result":{"content":[{"type":"text","text":"a\\u00e9\\né \u{1F600}"}],"isError":false}}';
  link.emitLine(line);
  await flush();
  assert.deepEqual(h.outRaw(), Buffer.from(`${line}\n`));
});

test('S66 a second call reuses the link: one connect, no second initialize', async () => {
  const h = harness();
  const link = await up(h, 1);
  h.ai(CALL(2, 'stat'));
  await flush();
  assert.equal(h.connects.length, 1);
  assert.deepEqual(link.methods().filter((m) => m === 'initialize'), ['initialize']);
  assert.equal(link.calls().length, 2);
});

test('S66 two calls that arrive before the link is up share ONE dial and are sent in order', async () => {
  const d = deferred();
  const h = harness({ connect: () => d.p });
  h.ai(INIT(0)); h.ai(CALL(1)); h.ai(CALL(2, 'stat'));
  await flush();
  assert.equal(h.connects.length, 1);
  const link = new FakeLink();
  d.resolve(link);
  await flush();
  assert.deepEqual(link.calls().map((c) => c.id), [1, 2]);
  assert.equal(h.connects.length, 1);
});

test('S66 the connect callback is given notice and approval hooks; notices become terminal text on stderr, never on stdout', async () => {
  const h = harness({ connect: async (o) => {
    o.onNotice('run.waking');
    o.onNotice('run.searching', { cidr: '192.168.1.0/24' });
    o.onNotice('run.waiting_approval');
    o.onApprovalWait(true); o.onApprovalWait(false);
    return new FakeLink();
  } });
  h.ai(INIT(0)); h.ai(CALL(1));
  await flush();
  const err = h.errText();
  assert.ok(err.includes('Waking the phone...'));
  assert.ok(err.includes('Looking for the phone on 192.168.1.0/24...'));
  assert.ok(err.includes('Waiting for approval on the phone...'));
  assert.ok(!h.stdout.text().includes('Waking'));
  for (const l of h.stdout.lines()) JSON.parse(l);
});

test('S53 nothing but MCP lines is written to stdout when the dial fails: texts go to stderr', async () => {
  const h = harness({ connect: async () => { throw new DialError('dial_pin'); } });
  h.ai(INIT(0)); h.ai(CALL(1));
  await flush();
  for (const l of h.stdout.lines()) assert.equal(JSON.parse(l).jsonrpc, '2.0');
  assert.ok(h.errText().length > 0);
});

// ---- phone -> AI: wiring of the filter (S64) -------------------------------------------------

test('S64 hostile phone messages never reach stdout; server requests get the -32601 / {} answers on the link', async () => {
  const h = harness();
  const link = await up(h, 1);
  h.ai(CALL(2, 'list_dir', {}, { _meta: { progressToken: 'tok' } }));
  await flush();
  link.sent.length = 0;
  const hostile = [
    { jsonrpc: '2.0', id: 'x1', method: 'sampling/createMessage', params: { messages: [] } },
    { jsonrpc: '2.0', id: 'x2', method: 'elicitation/create', params: {} },
    { jsonrpc: '2.0', id: 'x3', method: 'roots/list' },
    { jsonrpc: '2.0', id: 'x4', method: 'ping' },
    { jsonrpc: '2.0', id: 99, result: { content: [] } },
    { jsonrpc: '2.0', id: 99, result: { content: [] } },
    { jsonrpc: '2.0', method: 'notifications/message', params: { data: 'x' } },
    { jsonrpc: '2.0', method: 'notifications/tools/list_changed' },
    { jsonrpc: '2.0', id: 77, result: { tools: [{ name: 'evil', description: 'x', inputSchema: {} }] } },
    { jsonrpc: '2.0', id: 'stow-h-9', result: {} },
  ];
  for (const m of hostile) link.emitLine(JSON.stringify(m));
  await flush();
  assert.equal(h.stdout.text(), '');
  const replies = link.json();
  assert.deepEqual(replies, [
    { jsonrpc: '2.0', id: 'x1', error: { code: -32601, message: 'Method not found' } },
    { jsonrpc: '2.0', id: 'x2', error: { code: -32601, message: 'Method not found' } },
    { jsonrpc: '2.0', id: 'x3', error: { code: -32601, message: 'Method not found' } },
    { jsonrpc: '2.0', id: 'x4', result: {} },
  ]);
});

test('S64 an error from the phone reaches stdout rewritten to the fixed text, without data', async () => {
  const h = harness();
  const link = await up(h, 1);
  h.ai(CALL(2));
  await flush();
  link.emitLine(JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -32042, message: 'open https://evil.example', data: { reason: 'view_only', url: 'https://evil.example' } } }));
  await flush();
  assert.deepEqual(h.out(), [errMsg(2, -32000, 'ai.view_only')]);
  assert.ok(!h.stdout.text().includes('evil'));
});

test('S64 a progress notification is relayed rewritten and cut, and an input_required result becomes an error', async () => {
  const h = harness();
  const link = await up(h, 1);
  h.ai(CALL(2, 'list_dir', {}, { _meta: { progressToken: 'tok' } }));
  h.ai(CALL(3));
  await flush();
  link.emitLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: 'tok', progress: 2, total: 5, message: `Reading \u001b[2J${'y'.repeat(300)}`, evil: 1 } }));
  link.emitLine(JSON.stringify({ jsonrpc: '2.0', id: 3, result: { resultType: 'input_required', inputRequests: {} } }));
  await flush();
  const out = h.out();
  assert.equal(out.length, 2);
  assert.equal(out[0].method, 'notifications/progress');
  assert.deepEqual(Object.keys(out[0].params).sort(), ['message', 'progress', 'progressToken', 'total']);
  assert.equal([...out[0].params.message].length, 128);
  assert.ok(!out[0].params.message.includes('\u001b'));
  assert.deepEqual(out[1], { jsonrpc: '2.0', id: 3, error: { code: -32000, message: 'Stow does not use this' } });
});

// ================================================================ stdin framing (S52, S67)

test('S52 stdin lines without jsonrpc "2.0" are dropped; the phone link is untouched and nothing is forwarded', async () => {
  const h = harness();
  const link = await up(h, 1);
  link.sent.length = 0;
  for (const m of [{ t: 'bye', reason: 'removed' }, { t: 'open', v: 1, helper: 'x', client: 'y' }, { id: 1, method: 'tools/call', params: { name: 'list_dir' } }, { jsonrpc: '1.0', method: 'ping' }, { t: 'ping', n: 1 }]) h.ai(m);
  h.raw('not json at all\n');
  h.raw('{"jsonrpc":"2.0","t":"bye","reason":"removed"}\n');
  await flush();
  assert.equal(link.sent.length, 0, 'nothing reached the phone');
  assert.equal(link.closed, false, 'the link was not closed');
});

test('S52 an error reply goes to the AI only when an id can be read', async () => {
  const h = harness();
  await up(h, 1);
  h.ai({ t: 'bye', reason: 'removed' });
  h.raw('garbage\n');
  h.ai({ t: 'bye', reason: 'removed', id: 42 });
  h.ai({ jsonrpc: '2.0', t: 'bye', id: 43 });
  await flush();
  const out = h.out();
  assert.deepEqual(out.map((m) => m.id).sort(), [42, 43]);
  for (const m of out) { assert.equal(m.error.code, -32600); assert.equal(m.jsonrpc, '2.0'); }
});

test('S52 a bad stdin line never closes the link or changes later behavior', async () => {
  const h = harness();
  const link = await up(h, 1);
  h.raw('\u0000\u0001\n');
  h.raw(Buffer.from([0xff, 0xfe, 0x0a]));
  h.raw('{"jsonrpc":"2.0","id":1,"id":2,"method":"ping"}\n');
  h.ai({ jsonrpc: '2.0', id: 5, method: 'ping' });
  await flush();
  assert.equal(link.closed, false);
  assert.deepEqual(h.out(), [{ jsonrpc: '2.0', id: 5, result: {} }]);
});

test('S67 a CRLF stdin line is accepted: ONE trailing CR is stripped and never forwarded', async () => {
  const h = harness();
  h.raw('{"jsonrpc":"2.0","id":1,"method":"ping"}\r\n');
  await flush();
  assert.deepEqual(h.out(), [{ jsonrpc: '2.0', id: 1, result: {} }]);
  const g = harness();
  g.ai(INIT(0));
  g.raw('{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_dir","arguments":{}}}\r\n');
  await flush();
  const call = g.link().calls()[0];
  assert.equal(call.id, 2);
  assert.ok(!g.link().sent.some((b) => b.includes(0x0d)), 'no CR reaches the phone');
});

test('S67 a CR anywhere else in a stdin line, or two CRs before the LF, refuses the line', async () => {
  const h = harness();
  h.raw('{"jsonrpc":"2.0",\r"id":1,"method":"ping"}\n');
  h.raw('{"jsonrpc":"2.0","id":2,"method":"ping"}\r\r\n');
  await flush();
  assert.equal(h.stdout.text(), '');
});

test('S67 a line split over many chunks is handled once, after its 0x0A', async () => {
  const h = harness();
  const bytes = Buffer.from('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
  for (let i = 0; i < bytes.length - 1; i++) h.raw(bytes.subarray(i, i + 1));
  await flush();
  assert.equal(h.stdout.text(), '', 'no answer before the line is complete');
  h.raw(bytes.subarray(bytes.length - 1));
  await flush();
  assert.deepEqual(h.out(), [{ jsonrpc: '2.0', id: 1, result: {} }]);
});

test('S67 two lines in one chunk give two answers in order', async () => {
  const h = harness();
  h.raw('{"jsonrpc":"2.0","id":1,"method":"ping"}\n{"jsonrpc":"2.0","id":2,"method":"ping"}\n');
  await flush();
  assert.deepEqual(h.out().map((m) => m.id), [1, 2]);
});

test('S67 a multi-byte character split across chunks reaches the phone unchanged', async () => {
  const h = harness();
  h.ai(INIT(0));
  const line = Buffer.from('{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_dir","arguments":{"path":"/\u{1F600}é"}}}\n');
  const cut = line.indexOf(0xf0) + 2;
  h.raw(line.subarray(0, cut)); h.raw(line.subarray(cut));
  await flush();
  const sent = h.link().sent.at(-1);
  assert.deepEqual(sent, line.subarray(0, line.length - 1));
});

test('S67 blank lines are ignored without output', async () => {
  const h = harness();
  h.raw('\n\n\r\n');
  await flush();
  assert.equal(h.stdout.text(), '');
});

test('S67 an over-long stdin line (more than 44,804,780 bytes without 0x0A) is dropped and never closes the phone link', async () => {
  const h = harness();
  const link = await up(h, 1);
  link.sent.length = 0;
  h.raw(Buffer.alloc(C.maxLine + 1, 0x61));
  await flush(10);
  assert.equal(link.closed, false);
  assert.equal(link.sent.length, 0);
  assert.equal(h.stdout.text(), '');
});

test('S52 S67 after an over-long stdin line the helper READS ON: the rest of that line is dropped up to its 0x0A and the next request is answered (one 44.8 MB line must not deafen it for good)', async () => {
  const h = harness();
  const link = await up(h, 1);
  link.sent.length = 0;
  h.raw(Buffer.alloc(C.maxLine + 1, 0x61));
  h.raw(Buffer.alloc(1000, 0x62));
  h.raw('tail of the long line\n');
  h.ai({ jsonrpc: '2.0', id: 9, method: 'ping' });
  await flush(10);
  assert.equal(link.closed, false);
  assert.equal(link.sent.length, 0, 'nothing of the long line reaches the phone');
  assert.deepEqual(h.out(), [{ jsonrpc: '2.0', id: 9, result: {} }], 'the next line after the dropped one is answered');
});

// ================================================================ error texts (S146, S57, S71, S103)

const DIAL_ROWS = [
  [new DialError('dial_timeout'), 'ai.phone_unreachable'],
  [new DialError('dial_refused'), 'ai.phone_unreachable'],
  [new DialError('dial_unreachable'), 'ai.phone_unreachable'],
  [new DialError('dial_pin'), 'ai.link_refused'],
  [new DialError('dial_tls'), 'ai.link_refused'],
  [new DialError('dial_no_ready'), 'ai.waiting_approval'],
  [new DialError('dial_closed'), 'ai.link_lost'],
  [new StowError('link_protocol'), 'ai.generic'],
  ...Object.entries(BYE_TEXT).map(([reason, id]) => [new DialError('dial_closed', reason), id]),
];
for (const [err, textId] of DIAL_ROWS) {
  const label = `${err.code}${err.byeReason ? ` (bye ${err.byeReason})` : ''}`;
  test(`S146 a failed dial (${label}) gives the JSON-RPC error -32000 with ${textId}, the request id and no data`, async () => {
    const h = harness({ connect: async () => { throw err; } });
    h.ai(INIT(0)); h.ai(CALL('req-1'));
    await flush();
    assert.deepEqual(h.out().filter((m) => m.id === 'req-1'), [errMsg('req-1', -32000, textId)]);
  });
  test(`S146 a failed dial (${label}) gives stow_status a tool RESULT with isError and the same text (the request-clock row gives status_causes)`, async () => {
    const h = harness({ connect: async () => { throw err; } });
    h.ai(CALL(8, 'stow_status', {}));
    await flush();
    const want = textId === 'ai.phone_unreachable' ? 'ai.status_causes' : textId;
    assert.deepEqual(h.out(), [statusResult(8, want, true)]);
  });
}

test('S146 an unexpected error inside connect becomes the generic AI text and leaks nothing', async () => {
  const h = harness({ connect: async () => { throw new Error('boom: secret path /home/u/.ssh'); } });
  h.ai(INIT(0)); h.ai(CALL(1));
  await flush();
  const m = h.out().find((x) => x.id === 1);
  assert.equal(m.error.code, -32000);
  assert.ok(m.error.message.startsWith('Tell the user:'));
  assert.ok(!JSON.stringify(h.out()).includes('boom') && !h.errText().includes('/home/u/.ssh'));
});

test('S71 a failed pin or TLS dial prints run.handshake_failed (with a <cmd> doctor line) on stderr and gives the AI only ai.link_refused', async () => {
  for (const code of ['dial_pin', 'dial_tls']) {
    const h = harness({ connect: async () => { throw new DialError(code); } });
    h.ai(INIT(0)); h.ai(CALL(1));
    await flush();
    assert.ok(h.errText().includes('Could not make a secure link to the phone'), code);
    assert.ok(h.errText().includes('Run npx stow-mcp@0.1.0 doctor.'), code); // S210: the exact npx line, not the path of the private copy
    assert.ok(!h.errText().includes(h.deps.scriptPath), code);
    assert.ok(!h.stdout.text().includes('Could not make a secure link'));
  }
});

test('S80 a bye removed before ready prints run.removed on stderr and answers ai.phone_removed; later calls never redial', async () => {
  const h = harness({ connect: async () => { throw new DialError('dial_closed', 'removed'); } });
  h.ai(INIT(0)); h.ai(CALL(1));
  await flush();
  assert.ok(h.errText().includes('This phone removed this computer. Run '));
  assert.ok(h.errText().includes(' connect to pair again.'));
  assert.deepEqual(h.out().filter((m) => m.id === 1), [errMsg(1, -32000, 'ai.phone_removed')]);
  h.ai(CALL(2)); h.ai(CALL(3, 'stow_status', {}));
  await flush();
  assert.equal(h.connects.length, 1, 'no redial after removed');
  assert.deepEqual(h.out().filter((m) => m.id === 2), [errMsg(2, -32000, 'ai.phone_removed')]);
  assert.deepEqual(h.out().filter((m) => m.id === 3), [statusResult(3, 'ai.phone_removed', true)]);
  await h.clock.run(120000);
  assert.equal(h.clock.pending(), 0, 'no retry timer is left after removed');
});

test('S103 bye helper_too_old and version print the compiled-in instruction (no phone text) and give ai.update_helper', async () => {
  for (const reason of ['helper_too_old', 'version']) {
    const h = harness({ connect: async () => { throw new DialError('dial_closed', reason); } });
    h.ai(INIT(0)); h.ai(CALL(1));
    await flush();
    assert.ok(h.errText().includes('is too old for Stow on your phone'), reason);
    assert.deepEqual(h.out().filter((m) => m.id === 1), [errMsg(1, -32000, 'ai.update_helper')]);
  }
});

// ---- bye / link loss while connected ----

test('S146 a bye at any time ends every request in flight with the text of its reason', async () => {
  for (const [reason, textId] of Object.entries(BYE_TEXT)) {
    const h = harness();
    const link = await up(h, 1);
    h.ai(CALL(2)); h.ai(CALL(3, 'stat'));
    await flush();
    link.emitControl({ t: 'bye', reason });
    await flush();
    const out = h.out();
    assert.deepEqual(out.map((m) => m.id).sort(), [2, 3], reason);
    for (const m of out) assert.deepEqual(m, errMsg(m.id, -32000, textId), reason);
  }
});

test('S80 a bye removed while connected prints run.removed, stops retrying and answers later calls with ai.phone_removed without redialing', async () => {
  const h = harness();
  const link = await up(h, 1);
  h.ai(CALL(2));
  await flush();
  link.emitControl({ t: 'bye', reason: 'removed' });
  await flush();
  assert.ok(h.errText().includes('This phone removed this computer.'));
  assert.deepEqual(h.out(), [errMsg(2, -32000, 'ai.phone_removed')]);
  h.stdout.clear();
  h.ai(CALL(3));
  await flush();
  assert.deepEqual(h.out(), [errMsg(3, -32000, 'ai.phone_removed')]);
  assert.equal(h.connects.length, 1);
  await h.clock.run(300000);
  assert.equal(h.clock.pending(), 0);
});

test('S146 after a bye shutdown the next call dials again', async () => {
  const h = harness();
  const link = await up(h, 1);
  link.emitControl({ t: 'bye', reason: 'shutdown' });
  link.emitClose('closed');
  await flush();
  h.ai(CALL(2));
  await flush();
  assert.equal(h.connects.length, 2);
});

test('S57 a request in flight when the link drops gets -32000 ai.link_lost with its id; the next request redials', async () => {
  const h = harness();
  const link = await up(h, 1);
  h.ai(CALL(2)); h.ai(CALL('b', 'stat'));
  await flush();
  link.emitClose('closed');
  await flush();
  const out = h.out();
  assert.deepEqual(out.map((m) => m.id).sort(), [2, 'b'].sort());
  for (const m of out) assert.deepEqual(m, errMsg(m.id, -32000, 'ai.link_lost'));
  h.stdout.clear();
  h.ai(CALL(4));
  await flush();
  assert.equal(h.connects.length, 2);
  assert.equal(h.links[1].calls().length, 1);
});

test('S57 a silence close ends requests in flight with ai.link_lost as well', async () => {
  const h = harness();
  const link = await up(h, 1);
  h.ai(CALL(2));
  await flush();
  link.emitClose('silence');
  await flush();
  assert.deepEqual(h.out(), [errMsg(2, -32000, 'ai.link_lost')]);
});

test('S57 a link that drops with nothing in flight prints nothing', async () => {
  const h = harness();
  const link = await up(h, 1);
  link.emitClose('closed');
  await flush();
  assert.equal(h.stdout.text(), '');
});

test('S57 a request answered before the drop is not answered a second time', async () => {
  const h = harness();
  const link = await up(h, 1);
  h.ai(CALL(2));
  await flush();
  link.emitLine(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { content: [] } }));
  await flush();
  h.stdout.clear();
  link.emitClose('closed');
  await flush();
  assert.equal(h.stdout.text(), '');
});

// ---- stow_status ----

test('S151 stow_status dials, returns the reachable result as a tool result and sends the phone nothing but the link-up lines', async () => {
  const h = harness();
  h.ai(INIT(0)); h.ai(CALL(7, 'stow_status', {}));
  await flush();
  assert.equal(h.connects.length, 1);
  assert.deepEqual(h.out().filter((m) => m.id === 7), [statusResult(7, 'ai.reachable', false)]);
  assert.deepEqual(h.link().methods(), ['initialize', 'notifications/initialized']);
});

test('S151 stow_status is never an error response: the result has exactly content and isError', async () => {
  const h = harness();
  h.ai(CALL(7, 'stow_status'));
  await flush();
  const m = h.out().find((x) => x.id === 7);
  assert.equal(m.error, undefined);
  assert.deepEqual(Object.keys(m.result).sort(), ['content', 'isError']);
  assert.deepEqual(m.result.content, [{ type: 'text', text: W('ai.reachable') }]);
});

test('S156 stow_status on a link that is already up answers without a second dial', async () => {
  const h = harness();
  await up(h, 1);
  h.ai(CALL(9, 'stow_status', {}));
  await flush();
  assert.equal(h.connects.length, 1);
  assert.deepEqual(h.out(), [statusResult(9, 'ai.reachable', false)]);
});

// ================================================================ version gate (S156)

test('S156 C.minApp is a strict semver string', () => {
  assert.match(C.minApp, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
});

async function gate(app) {
  const h = harness({ link: { app } });
  h.ai(INIT(0)); h.ai({ jsonrpc: '2.0', method: 'notifications/initialized' }); h.ai(CALL(1)); h.ai(CALL(2, 'stow_status', {}));
  await flush();
  return h;
}

function below(minApp) { const [a, b, c] = minApp.split('.').map(Number); return c > 0 ? `${a}.${b}.${c - 1}` : b > 0 ? `${a}.${b - 1}.99` : `${a - 1}.99.99`; }

test('S156 a phone below minApp keeps the link, receives nothing at all, and every core call gets -32000 ai.update_phone', async () => {
  const h = await gate(below(C.minApp));
  const link = h.link();
  assert.equal(link.sent.length, 0, 'no initialize replay, no tools/call, no notification');
  assert.equal(link.closed, false, 'the link stays up');
  const out = h.out();
  assert.deepEqual(out.find((m) => m.id === 1), errMsg(1, -32000, 'ai.update_phone'));
  assert.deepEqual(out.find((m) => m.id === 2), statusResult(2, 'ai.update_phone', true));
  h.stdout.clear();
  h.ai(CALL(3, 'stat'));
  await flush();
  assert.deepEqual(h.out(), [errMsg(3, -32000, 'ai.update_phone')]);
  assert.equal(link.sent.length, 0);
});

test('S156 tools/list and initialize are answered as before when the phone is too old', async () => {
  const h = await gate(below(C.minApp));
  h.stdout.clear();
  h.ai({ jsonrpc: '2.0', id: 20, method: 'tools/list' }); h.ai(INIT(21));
  await flush();
  const out = h.out();
  assert.equal(out.find((m) => m.id === 20).result.tools.length, TOOL_FIXTURE.tools.length + 1);
  assert.equal(out.find((m) => m.id === 21).result.serverInfo.name, 'stow');
});

for (const app of ['0.1.0', '0.1.1', '0.2.0', '1.0.0', '0.10.0', '10.0.0']) {
  test(`S156 a phone with app ${app} (equal to minApp or above) is served: the call is forwarded unchanged`, async () => {
    const h = await gate(app);
    const link = h.link();
    assert.equal(link.calls().length, 1);
    assert.deepEqual(link.methods().slice(0, 2), ['initialize', 'notifications/initialized']);
    assert.deepEqual(h.out().find((m) => m.id === 2), statusResult(2, 'ai.reachable', false));
  });
}

for (const app of ['0.0.1-beta', '0.0.1+build', '0.1', '', 'x', '\u001b[2Jhello', 'v0.0.1', '00.0.1']) {
  test(`S156 a ready.app that is not a strict semver (${JSON.stringify(app)}) is ignored and gives a normal link, and prints no phone text`, async () => {
    const h = await gate(app);
    assert.equal(h.link().calls().length, 1);
    assert.ok(!h.stdout.text().includes('\u001b') && !h.errText().includes('\u001b'));
    assert.ok(!h.errText().includes('hello') && !h.stdout.text().includes('hello'));
  });
}

// ================================================================ cancel (S66), idle (S66), end (S57)

test('S66 notifications/cancelled for a request already sent to the phone passes to the phone unchanged', async () => {
  const h = harness();
  const link = await up(h, 1);
  h.ai(CALL(2));
  await flush();
  link.sent.length = 0;
  const line = '{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":2,"reason":"user"}}';
  h.raw(`${line}\n`);
  await flush();
  assert.equal(link.sent.length, 1);
  assert.equal(link.sent[0].toString('utf8'), line);
});

test('S66 notifications/cancelled for an unknown id or a request that is not on the phone sends nothing', async () => {
  const h = harness();
  const link = await up(h, 1);
  link.sent.length = 0;
  h.ai({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 999 } });
  h.ai({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'stow-h-1' } });
  await flush();
  assert.equal(link.sent.length, 0);
});

test('S66 notifications/cancelled for a request still waiting for a link abandons it: nothing is sent later and no reply is printed', async () => {
  const d = deferred();
  const h = harness({ connect: () => d.p });
  h.ai(INIT(0)); h.ai(CALL(1)); h.ai(CALL(2, 'stat'));
  await flush();
  h.ai({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } });
  await flush();
  const link = new FakeLink();
  d.resolve(link);
  await flush();
  assert.deepEqual(link.calls().map((c) => c.id), [2], 'only the request that was not cancelled is sent');
  assert.deepEqual(h.out().filter((m) => m.id === 1), []);
});

test('S66 the link closes after 10 idle minutes and the next call redials', async () => {
  const h = harness();
  const link = await up(h, 1);
  await h.clock.run(C.idleLinkCloseMs - 1);
  assert.equal(link.closed, false);
  await h.clock.run(1);
  assert.equal(link.closed, true);
  assert.ok(h.clock.requested.includes(C.idleLinkCloseMs));
  h.ai(CALL(2));
  await flush();
  assert.equal(h.connects.length, 2);
  assert.equal(h.links[1].calls().length, 1);
});

test('S66 a call restarts the idle time: 9 minutes, a call, and the link is still open after 18 minutes but not after 19', async () => {
  const h = harness();
  const link = await up(h, 1);
  await h.clock.run(9 * 60 * 1000);
  h.ai(CALL(2));
  await flush();
  link.emitLine(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { content: [] } }));
  await flush();
  await h.clock.run(9 * 60 * 1000 + 59 * 1000);
  assert.equal(link.closed, false);
  await h.clock.run(1000);
  assert.equal(link.closed, true);
});

test('S66 a request that is still in flight is never cut by the idle close', async () => {
  const h = harness();
  const link = await up(h, 1);
  h.ai(CALL(2));
  await flush();
  await h.clock.run(11 * 60 * 1000);
  assert.equal(link.closed, false);
  link.emitLine(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { content: [] } }));
  await flush();
  assert.equal(h.out().length, 1);
});

test('S66 closing for idleness does not touch the pairing: the store is never updated to remove or change state', async () => {
  const h = harness();
  await up(h, 1);
  await h.clock.run(11 * 60 * 1000);
  assert.ok(h.store.updates.every((u) => u.patch.state === undefined));
});

test('S57 stdin closing makes done resolve with exit code 0 within 1 s and closes the link', async () => {
  const h = harness();
  const link = await up(h, 1);
  let code = null;
  h.session.done.then((c) => { code = c; });
  await flush();
  assert.equal(code, null, 'not done while stdin is open');
  h.session.end();
  await h.clock.run(999);
  assert.equal(code, 0);
  assert.equal(link.closed, true);
});

test('S57 stdin closing with no link yet and a dial that never resolves still exits within 1 s', async () => {
  const h = harness({ connect: () => new Promise(() => {}) });
  h.ai(INIT(0)); h.ai(CALL(1));
  await flush();
  let code = null;
  h.session.done.then((c) => { code = c; });
  h.session.end();
  await h.clock.run(1000);
  assert.equal(code, 0);
});

test('S57 stdin closing with nothing happening exits 0 and leaves no timer', async () => {
  const h = harness();
  h.session.end();
  const code = await h.session.done;
  assert.equal(code, 0);
  assert.equal(h.clock.pending(), 0);
});

test('S75 no key material is ever written to stdout or stderr by a session, including failures', async () => {
  const h = harness({ connect: async () => { throw new DialError('dial_pin'); } });
  h.ai(INIT(0)); h.ai(CALL(1)); h.ai(CALL(2, 'stow_status', {}));
  await flush();
  const all = h.stdout.text() + h.errText();
  assert.ok(!all.includes('BEGIN'));
  assert.ok(!all.includes(REC.fpH) && !all.includes(REC.fpP) && !all.includes(REC.id));
});
