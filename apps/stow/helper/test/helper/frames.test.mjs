// Group "helper": lines, frames and classification on the Node side (api-link-v1 2.4; spec 2.1, 3.2). Rules S5, S54, S67, S103, S109 (data
// half). The Dart side has its own tests; link-interop/test/01_crypto_parity.test.mjs runs the differential fuzz of both classifiers
// as the SECOND checker. This file needs neither Dart nor a phone: a wrong src/frames.mjs fails here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ByteLineSplitter, classifyLine, encodeFrame, RefusalReason, ByeReason, PAIRING_FRAME_TYPES, SESSION_FRAME_TYPES } from '../../src/frames.mjs';
import { C } from '../../src/constants.mjs';
import { vectors, bv } from '../crypto/support/vec.mjs';
import { prng } from './support/util.mjs';

const S = (s) => Buffer.from(s, 'utf8');
const cls = (line, phase) => classifyLine(Buffer.isBuffer(line) ? line : S(line), { phase });
const refused = (line, phase, reason, why = '') => {
  const r = cls(line, phase);
  assert.equal(r.kind, 'refused', `${why}: expected a refusal, got ${JSON.stringify(r).slice(0, 200)}`);
  assert.equal(r.reason, reason, why);
};
const bytes = (n, v) => Buffer.alloc(n, v);
const b64 = (b) => Buffer.from(b).toString('base64url');

// ---------------------------------------------------------------- constants and enums (the wire strings are shared with Dart)
test('S67 the wire codes: RefusalReason has the 17 codes of api 2.4 and ByeReason the six bye reasons, frozen; the phase sets are the two disjoint lists', () => {
  assert.deepEqual(Object.values(RefusalReason).sort(), ['bad_json', 'bad_length', 'bad_method', 'bad_type', 'bad_value', 'duplicate_key', 'jsonrpc_and_t', 'missing_field', 'no_type', 'not_object', 'not_utf8', 'raw_cr', 'raw_nul', 'too_deep', 'too_long', 'too_many_containers', 'unknown_type']);
  assert.equal(Object.values(RefusalReason).length, 17);
  assert.ok(Object.isFrozen(RefusalReason) && Object.isFrozen(ByeReason));
  assert.deepEqual(Object.values(ByeReason).sort(), ['busy', 'helper_too_old', 'not_approved', 'removed', 'shutdown', 'version']);
  assert.deepEqual([...PAIRING_FRAME_TYPES], ['hello', 'challenge', 'reveal', 'proof', 'allow', 'confirm', 'done']);
  assert.deepEqual([...SESSION_FRAME_TYPES], ['open', 'ready', 'ping', 'pong', 'bye']);
});

test('S67 the limits the classifier uses are the constants of the spec: 4096 before the pairing ends, 44,804,780 in a session, depth 32, 100,000 containers', () => {
  assert.equal(C.preHelloMaxBytes, 4096);
  assert.equal(C.maxLine, 44804780);
  assert.equal(C.jsonMaxDepth, 32);
  assert.equal(C.jsonMaxContainers, 100000);
});

// ---------------------------------------------------------------- the vectors file: every line, both phases
test('S5 S54 S67 S103 S109 classifyLine gives the class, the frame type and the refusal reason of every one of the 124 vectors (both phases)', () => {
  const rows = vectors.classify;
  assert.equal(rows.length, 124);
  let control = 0; let mcp = 0; let ref = 0;
  for (const row of rows) {
    const line = bv(row.line);
    const r = classifyLine(line, { phase: row.phase });
    if (row.class === 'control') {
      control++;
      assert.equal(r.kind, 'control', row.id);
      assert.equal(r.frame.t, row.t, row.id);
    } else if (row.class === 'mcp') {
      mcp++;
      assert.equal(r.kind, 'mcp', row.id);
      assert.equal(Object.getPrototypeOf(r.json), null, `${row.id}: McpLine.json is built with Object.create(null)`);
    } else {
      ref++;
      assert.ok(RefusalReason[row.reason], `${row.id}: the vector names a reason that RefusalReason does not have: ${row.reason}`);
      assert.deepEqual({ kind: r.kind, reason: r.reason }, { kind: 'refused', reason: RefusalReason[row.reason] }, row.id);
    }
  }
  assert.deepEqual([control, mcp, ref], [31, 3, 90]);
  for (const phase of ['pairing', 'session']) assert.ok(rows.some((x) => x.phase === phase && x.class === 'control'), `no control vector in phase ${phase}`);
});

test('S67 the classifier works on bytes: a Buffer and a plain Uint8Array of the same line give the same result', () => {
  for (const row of vectors.classify.filter((x) => x.class === 'control').slice(0, 10)) {
    const b = bv(row.line);
    const u = new Uint8Array(b);
    assert.deepEqual(classifyLine(u, { phase: row.phase }), classifyLine(b, { phase: row.phase }), row.id);
  }
});

// ---------------------------------------------------------------- order of the checks (api 2.4: first failure wins)
test('S67 the first failing check wins: cap, NUL, CR, UTF-8, first byte, JSON, depth/containers, duplicate key, jsonrpc+t, type, schema', () => {
  const pad = (n) => 'a'.repeat(n);
  refused(`{"t":"done","p":"${pad(4100)}\u0000"}`, 'pairing', RefusalReason.tooLong, 'cap beats NUL');
  refused(Buffer.concat([S('{"t":"done"\u0000'), Buffer.from([0x0d, 0xff])]), 'pairing', RefusalReason.rawNul, 'NUL beats CR and UTF-8');
  refused(Buffer.concat([S('{"t":"done"'), Buffer.from([0x0d, 0xff])]), 'pairing', RefusalReason.rawCr, 'CR beats UTF-8');
  refused(Buffer.from([0xff, 0x7b, 0x7d]), 'pairing', RefusalReason.notUtf8, 'UTF-8 beats first byte');
  refused('x{"t":"done"', 'pairing', RefusalReason.notObject, 'first byte beats JSON');
  refused('{"t":"done","t":"done",}', 'pairing', RefusalReason.badJson, 'JSON beats duplicate key');
  refused('{"jsonrpc":"2.0","jsonrpc":"2.0","t":"x"}', 'session', RefusalReason.duplicateKey, 'duplicate key beats jsonrpc+t');
  refused('{"jsonrpc":"2.0","t":"x"}', 'session', RefusalReason.bothJsonrpcAndT, 'jsonrpc+t beats the type check');
  refused('{"v":1}', 'session', RefusalReason.noType);
  refused('{"t":"ping","n":"x"}', 'pairing', RefusalReason.unknownType, 'a type of the other phase is unknown before its schema is read');
});

// ---------------------------------------------------------------- limits at their exact boundaries (S54, S67)
const deepLine = (n) => `{"jsonrpc":"2.0","x":${'['.repeat(n - 1)}${']'.repeat(n - 1)}}`;
const deepObjLine = (n) => `{"jsonrpc":"2.0","x":${'{"a":'.repeat(n - 1)}1${'}'.repeat(n - 1)}}`;
const containerLine = (n, inner = '[]') => `{"jsonrpc":"2.0","x":[${Array.from({ length: n - 2 }, () => inner).join(',')}]}`;

test('S54 S67 depth: the top-level object is depth 1; 32 levels are accepted and 33 are tooDeep (arrays, objects, mixed); brackets inside strings do not count', () => {
  assert.equal(cls(deepLine(32), 'session').kind, 'mcp');
  refused(deepLine(33), 'session', RefusalReason.tooDeep);
  assert.equal(cls(deepObjLine(32), 'session').kind, 'mcp');
  refused(deepObjLine(33), 'session', RefusalReason.tooDeep);
  assert.equal(cls(`{"jsonrpc":"2.0","x":${'[{"a":'.repeat(15)}[]${'}]'.repeat(15)}}`, 'session').kind, 'mcp', '1 + 30 + 1 levels');
  refused(`{"jsonrpc":"2.0","x":${'[{"a":'.repeat(16)}1${'}]'.repeat(16)}}`, 'session', RefusalReason.tooDeep);
  assert.equal(cls(`{"jsonrpc":"2.0","x":"${'['.repeat(200)}\\"${'['.repeat(200)}"}`, 'session').kind, 'mcp');
  // a pairing-phase line is under 4096 bytes, so its depth limit is the same rule on a short line
  assert.equal(cls(`{"t":"done","x":${'['.repeat(31)}${']'.repeat(31)}}`, 'pairing').kind, 'control');
  refused(`{"t":"done","x":${'['.repeat(32)}${']'.repeat(32)}}`, 'pairing', RefusalReason.tooDeep);
});

test('S54 S67 containers: every object and array counts, the top-level object included; 100,000 are accepted and 100,001 are tooManyContainers', () => {
  const N = C.jsonMaxContainers;
  assert.equal(cls(containerLine(N), 'session').kind, 'mcp', 'exactly 100,000 containers');
  refused(containerLine(N + 1), 'session', RefusalReason.tooManyContainers, '100,001');
  assert.equal(cls(containerLine(N, '{}'), 'session').kind, 'mcp', 'objects count like arrays');
  refused(containerLine(N + 1, '{}'), 'session', RefusalReason.tooManyContainers);
  assert.equal(cls(containerLine(N, '[]'), 'session').kind, 'mcp');
  // containers inside strings are not containers
  assert.equal(cls(`{"jsonrpc":"2.0","x":"${'[]'.repeat(N)}"}`, 'session').kind, 'mcp');
  // the 100,000 limit is on the count, not the depth: 100,001 containers that are each at depth 2 are refused for the count
  refused(`{"jsonrpc":"2.0","x":${'[]'.repeat(0)}[${Array.from({ length: N - 1 }, () => '[]').join(',')}]}`, 'session', RefusalReason.tooManyContainers, 'top object + outer array + 99,999 = 100,001');
});

test('S54 S67 line cap: 4096 bytes are accepted before the pairing ends and 4097 are tooLong; 44,804,780 bytes are accepted in a session and 44,804,781 are tooLong', () => {
  const filler = (total, head, tail) => `${head}${'a'.repeat(total - head.length - tail.length)}${tail}`;
  const p4096 = filler(4096, '{"t":"done","pad":"', '"}');
  assert.equal(Buffer.byteLength(p4096), 4096);
  assert.equal(cls(p4096, 'pairing').frame.t, 'done');
  refused(filler(4097, '{"t":"done","pad":"', '"}'), 'pairing', RefusalReason.tooLong);
  // the same 4097 bytes are fine in a session (the session cap is the large one)
  assert.equal(cls(filler(4097, '{"jsonrpc":"2.0","pad":"', '"}'), 'session').kind, 'mcp');
  const max = C.maxLine;
  const exact = filler(max, '{"jsonrpc":"2.0","pad":"', '"}');
  assert.equal(exact.length, max);
  assert.equal(cls(exact, 'session').kind, 'mcp', 'exactly the cap');
  const over = filler(max + 1, '{"jsonrpc":"2.0","pad":"', '"}');
  refused(over, 'session', RefusalReason.tooLong, 'one byte over the cap');
  // the cap is the first check: an over-long line that is also invalid is tooLong
  refused(`${over.slice(0, -2)}\u0000"}`, 'session', RefusalReason.tooLong, 'cap beats NUL');
  // the cap counts bytes, not characters
  const wide = `{"t":"done","p":"${'\u00e9'.repeat(2038)}a"}`;
  assert.equal(Buffer.byteLength(wide), 4096);
  assert.equal(cls(wide, 'pairing').frame.t, 'done');
  refused(`{"t":"done","p":"${'\u00e9'.repeat(2039)}"}`, 'pairing', RefusalReason.tooLong, '4097 bytes in 2058 characters');
});

// ---------------------------------------------------------------- the scanner (spec 2.1: own grammar, not JSON.parse)
test('S67 scanner: lone surrogates are ACCEPTED in values and keys, an escaped NUL is fine (a raw one is not), and nested duplicate keys are allowed (only the top level is checked)', () => {
  assert.equal(cls('{"jsonrpc":"2.0","x":"\\ud800"}', 'session').kind, 'mcp');
  assert.equal(cls('{"jsonrpc":"2.0","x":"\\udc00\\ud800"}', 'session').kind, 'mcp');
  assert.equal(cls('{"jsonrpc":"2.0","\\ud800":1}', 'session').kind, 'mcp');
  assert.equal(cls('{"jsonrpc":"2.0","x":"a\\u0000b"}', 'session').kind, 'mcp');
  assert.equal(cls('{"jsonrpc":"2.0","a":{"k":1,"k":2},"b":[{"k":1,"k":2}]}', 'session').kind, 'mcp');
  refused('{"t":"done","x":"\\ud83d\\ude0"}', 'pairing', RefusalReason.badJson, 'an escape needs 4 hex digits');
  refused('{"t":"done","x":"\\uD83G"}', 'pairing', RefusalReason.badJson);
  assert.equal(cls('{"t":"done","x":"\\uD83D\\uDE00\\u00E9\\/\\b\\f\\n\\r\\t\\\\\\""}', 'pairing').kind, 'control');
  refused('{"jsonrpc":"2.0","a":1,"b":2,"a":3}', 'session', RefusalReason.duplicateKey, 'a duplicate that is not adjacent');
  refused('{"jsonrpc":"2.0","\\u0061":1,"a":3}', 'session', RefusalReason.duplicateKey, 'a duplicate after unescaping');
});

test('S67 scanner: only the four JSON whitespace characters; every other space-like byte or character is bad_json; numbers follow RFC 8259; nothing may follow the closing brace', () => {
  assert.equal(cls('{ "t" :\t"done" , "x" : [ 1 , 2 ] }', 'pairing').frame.t, 'done');
  for (const ws of ['\u000b', '\u000c', '\u00a0', '\u2028', '\u3000', '\ufeff']) refused(`{"t":"done"${ws}}`, 'pairing', RefusalReason.badJson, `U+${ws.codePointAt(0).toString(16)} is not JSON whitespace`);
  for (const bad of ['+1', '.5', '1.', '01', '-', '1e', '1e+', '0x10', 'Infinity', '-Infinity', 'NaN', 'true1', 'nul', 'tru', 'True', 'undefined']) refused(`{"t":"done","x":${bad}}`, 'pairing', RefusalReason.badJson, bad);
  for (const good of ['0', '-0', '1', '-1', '0.5', '1e3', '1E-3', '1.5e+10', 'true', 'false', 'null', '[]', '{}', '""', '[1,[2,{"a":null}]]']) assert.equal(cls(`{"t":"done","x":${good}}`, 'pairing').kind, 'control', good);
  refused('{"t":"done"} ', 'pairing', RefusalReason.badJson, 'a space after the object');
  refused('{"t":"done"}{}', 'pairing', RefusalReason.badJson);
  refused('{"t":"done","x":[1,]}', 'pairing', RefusalReason.badJson);
  refused('{"t":"done","x":[,1]}', 'pairing', RefusalReason.badJson);
  refused('{"t":"done","x":{"a"}}', 'pairing', RefusalReason.badJson);
  refused('{"t":"done" "x":1}', 'pairing', RefusalReason.badJson);
  refused('{"t":"done","x":NaN}', 'pairing', RefusalReason.badJson, 'a bad value in an EXTRA key is still bad JSON: the scanner reads everything');
});

// ---------------------------------------------------------------- extra keys, prototypes, integers (S109 data half, S67)
test('S109 S5 extra keys are ignored and never reach the frame object: a frame holds exactly the schema fields of its type', () => {
  const r = cls(`{"t":"hello","v":1,"m":"qr","com":"${b64(bytes(32, 1))}","mac0":"${b64(bytes(32, 2))}","name":"Pixel","port":49517,"fpP":"x","fpH":["y"],"extra":{"a":1},"t2":"x"}`, 'pairing');
  assert.equal(r.kind, 'control');
  assert.deepEqual(Object.keys(r.frame).sort(), ['com', 'mac0', 'm', 'name', 'port', 't', 'v'].sort());
  const d = cls('{"t":"done","fpP":"AAAA","anything":1}', 'pairing');
  assert.deepEqual(d.frame, { t: 'done' });
  const p = cls('{"t":"ping","n":7,"jsonrpc":null}', 'session');
  assert.equal(p.kind, 'refused', 'a key named jsonrpc is present even when its value is null: both jsonrpc and t');
  assert.equal(p.reason, RefusalReason.bothJsonrpcAndT);
});

test('S67 prototype pollution: a __proto__ or constructor key changes no prototype, in an McpLine, in a control frame and in nested objects', () => {
  const before = Object.getOwnPropertyNames(Object.prototype).sort();
  const m = cls('{"jsonrpc":"2.0","__proto__":{"polluted":true},"constructor":{"prototype":{"p2":1}},"params":{"__proto__":{"p3":1}}}', 'session');
  assert.equal(m.kind, 'mcp');
  assert.equal(Object.getPrototypeOf(m.json), null);
  assert.equal(Object.hasOwn(m.json, '__proto__'), true, '__proto__ is an ordinary own key of the null-prototype object');
  const f = cls('{"t":"ping","n":1,"__proto__":{"polluted":true},"constructor":"x"}', 'session');
  assert.equal(f.kind, 'control');
  assert.equal(Object.getPrototypeOf(f.frame), Object.prototype);
  assert.equal(f.frame.polluted, undefined);
  assert.deepEqual(Object.keys(f.frame).sort(), ['n', 't']);
  assert.equal({}.polluted, undefined);
  assert.equal({}.p2, undefined);
  assert.equal({}.p3, undefined);
  assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), before);
  // a __proto__ key twice is a duplicate key like any other
  refused('{"jsonrpc":"2.0","__proto__":1,"__proto__":2}', 'session', RefusalReason.duplicateKey);
});

test('S5 S67 integers: a JSON integer is a token without ".", "e", "E"; 0..2^53-1 are accepted for n; larger is bad_value; the token, not JSON.parse, decides (1.0 and 1e0 are not integers)', () => {
  const ping = (tok) => `{"t":"ping","n":${tok}}`;
  assert.deepEqual(cls(ping('0'), 'session').frame, { t: 'ping', n: 0 });
  assert.deepEqual(cls(ping('9007199254740991'), 'session').frame, { t: 'ping', n: 9007199254740991 });
  refused(ping('9007199254740992'), 'session', RefusalReason.badValue);
  refused(ping('9007199254740993'), 'session', RefusalReason.badValue, 'JSON.parse would round this to ...992: the token is compared as an integer');
  refused(ping('18446744073709551616'), 'session', RefusalReason.badValue);
  for (const tok of ['1.0', '1e0', '1E0', '10e-1', '0.0']) refused(ping(tok), 'session', RefusalReason.badType, tok);
  refused(ping('-1'), 'session', RefusalReason.badValue);
  refused(ping('"1"'), 'session', RefusalReason.badType);
  refused(ping('true'), 'session', RefusalReason.badType);
  refused(ping('null'), 'session', RefusalReason.badType);
  refused(ping('[1]'), 'session', RefusalReason.badType);
  // v is a JSON integer too, but its VALUE is not checked by the parser
  const h = (v) => `{"t":"challenge","v":${v},"nh":"${b64(bytes(16, 3))}","name":"Mac"}`;
  assert.equal(cls(h('1'), 'pairing').frame.v, 1);
  assert.equal(cls(h('2'), 'pairing').frame.v, 2, 'v = 2 is a valid line: the machine compares it to 1');
  assert.equal(cls(h('0'), 'pairing').frame.v, 0);
  refused(h('1.0'), 'pairing', RefusalReason.badType);
});

test('S5 S67 strings in frames: at most 4096 UTF-8 bytes (more is bad_length), measured in bytes; escapes are decoded; client may be empty; ports are 1024..65535', () => {
  const open = (client) => `{"t":"open","v":1,"helper":"0.1.0","client":${JSON.stringify(client)}}`;
  assert.equal(cls(open(''), 'session').frame.client, '');
  assert.equal(cls(open('a'.repeat(4096)), 'session').frame.client.length, 4096);
  refused(open('a'.repeat(4097)), 'session', RefusalReason.badLength);
  assert.equal(cls(open('\u00e9'.repeat(2048)), 'session').frame.client.length, 2048, '2048 two-byte characters are 4096 bytes');
  refused(open('\u00e9'.repeat(2049)), 'session', RefusalReason.badLength, '4098 bytes');
  assert.equal(cls('{"t":"open","v":1,"helper":"0.1.0","client":"\\u00e9\\ud83d\\ude00\\n"}', 'session').frame.client, '\u00e9\u{1F600}\n');
  const ready = (app, min) => `{"t":"ready","v":1,"app":${JSON.stringify(app)},"minHelper":${JSON.stringify(min)}}`;
  assert.equal(cls(ready('1.0.0', '0.1.0'), 'session').frame.minHelper, '0.1.0');
  refused(ready('1.0.0', 'x'.repeat(4097)), 'session', RefusalReason.badLength);
  const hello = (port) => `{"t":"hello","v":1,"m":"qr","com":"${b64(bytes(32, 1))}","mac0":"${b64(bytes(32, 1))}","name":"P","port":${port}}`;
  for (const ok of [1024, 49517, 65535]) assert.equal(cls(hello(ok), 'pairing').frame.port, ok);
  for (const bad of [0, 1023, 65536, 100000]) refused(hello(bad), 'pairing', RefusalReason.badValue, String(bad));
  refused(hello('"1"'), 'pairing', RefusalReason.badType);
});

test('S5 S103 bye reasons: the six wire strings are accepted, anything else (long, hostile, other case) is bad_value and never kept in the result', () => {
  for (const reason of Object.values(ByeReason)) assert.deepEqual(cls(`{"t":"bye","reason":"${reason}"}`, 'session').frame, { t: 'bye', reason });
  for (const bad of ['', 'Removed', 'removed ', 'gone', 'x'.repeat(5000), '\u001b[2J', 'removed\u0000']) {
    const r = cls(`{"t":"bye","reason":${JSON.stringify(bad)}}`, 'session');
    assert.equal(r.kind, 'refused', JSON.stringify(bad).slice(0, 40));
    assert.equal(r.reason, RefusalReason.badValue);
    assert.equal(JSON.stringify(r).includes('x'.repeat(100)), false, 'the hostile text is not in the result');
  }
  assert.equal(cls('{"t":"allow","perm":"view"}', 'pairing').frame.perm, 'view');
  assert.equal(cls('{"t":"allow","perm":"edit"}', 'pairing').frame.perm, 'edit');
  refused('{"t":"allow","perm":"View"}', 'pairing', RefusalReason.badValue);
});

// ---------------------------------------------------------------- encodeFrame: bytes, order, escaping
const K32 = (n) => bytes(32, n);
const FRAMES = {
  hello: { t: 'hello', v: 1, m: 'qr', com: K32(0x11), mac0: K32(0x22), name: 'Pixel', port: 49517 },
  challenge: { t: 'challenge', v: 1, nh: bytes(16, 0x33), name: 'Laptop-A' },
  reveal: { t: 'reveal', np: bytes(16, 0x44), mac: K32(0x55) },
  proof: { t: 'proof', mac: K32(0x66) },
  allow: { t: 'allow', perm: 'edit' },
  confirm: { t: 'confirm', mac: K32(0x77) },
  done: { t: 'done' },
  open: { t: 'open', v: 1, helper: '0.1.0', client: 'Claude Code' },
  ready: { t: 'ready', v: 1, app: '1.2.3', minHelper: '0.1.0' },
  ping: { t: 'ping', n: 42 },
  pong: { t: 'pong', n: 42 },
  bye: { t: 'bye', reason: 'helper_too_old' },
};
const WIRE = {
  hello: `{"t":"hello","v":1,"m":"qr","com":"${b64(K32(0x11))}","mac0":"${b64(K32(0x22))}","name":"Pixel","port":49517}\n`,
  challenge: `{"t":"challenge","v":1,"nh":"${b64(bytes(16, 0x33))}","name":"Laptop-A"}\n`,
  reveal: `{"t":"reveal","np":"${b64(bytes(16, 0x44))}","mac":"${b64(K32(0x55))}"}\n`,
  proof: `{"t":"proof","mac":"${b64(K32(0x66))}"}\n`,
  allow: '{"t":"allow","perm":"edit"}\n',
  confirm: `{"t":"confirm","mac":"${b64(K32(0x77))}"}\n`,
  done: '{"t":"done"}\n',
  open: '{"t":"open","v":1,"helper":"0.1.0","client":"Claude Code"}\n',
  ready: '{"t":"ready","v":1,"app":"1.2.3","minHelper":"0.1.0"}\n',
  ping: '{"t":"ping","n":42}\n',
  pong: '{"t":"pong","n":42}\n',
  bye: '{"t":"bye","reason":"helper_too_old"}\n',
};

test('S5 S111 encodeFrame writes, for each of the 12 frame types, exactly: compact JSON, "t" first, the fields in the order of api 2.4, byte fields as base64url without padding, one 0x0A at the end', () => {
  assert.deepEqual(Object.keys(FRAMES).sort(), [...PAIRING_FRAME_TYPES, ...SESSION_FRAME_TYPES].sort());
  for (const [t, frame] of Object.entries(FRAMES)) {
    const out = encodeFrame(frame);
    assert.ok(Buffer.isBuffer(out), t);
    assert.equal(out.toString('utf8'), WIRE[t], t);
    assert.equal(out.at(-1), 0x0a);
    assert.equal(out.indexOf(0x0a), out.length - 1, `${t}: no other 0x0A`);
  }
});

test('S5 S111 encodeFrame ignores the key order of the input object and writes only the schema fields in schema order', () => {
  const shuffled = { port: 49517, name: 'Pixel', mac0: K32(0x22), com: K32(0x11), m: 'qr', v: 1, t: 'hello' };
  assert.equal(encodeFrame(shuffled).toString('utf8'), WIRE.hello);
  const withExtra = { ...FRAMES.done, fpP: 'x', secret: 'do not send' };
  assert.equal(encodeFrame(withExtra).toString('utf8'), '{"t":"done"}\n');
  const ping = { n: 1, junk: 1, t: 'ping' };
  assert.equal(encodeFrame(ping).toString('utf8'), '{"t":"ping","n":1}\n');
});

test('S5 S67 round trip: classifyLine(encodeFrame(f)) gives the same frame back for every type, in the phase of its type, with Buffer byte fields', () => {
  for (const [t, frame] of Object.entries(FRAMES)) {
    const phase = PAIRING_FRAME_TYPES.includes(t) ? 'pairing' : 'session';
    const wire = encodeFrame(frame);
    const r = classifyLine(wire.subarray(0, wire.length - 1), { phase });
    assert.equal(r.kind, 'control', t);
    assert.deepEqual(r.frame, frame, t);
    for (const [k, v] of Object.entries(r.frame)) if (k !== 't' && typeof frame[k] === 'object') assert.ok(Buffer.isBuffer(v), `${t}.${k} is a Buffer`);
    // the same line in the OTHER phase is an unknown type
    const other = classifyLine(wire.subarray(0, wire.length - 1), { phase: phase === 'pairing' ? 'session' : 'pairing' });
    assert.deepEqual([other.kind, other.reason], ['refused', RefusalReason.unknownType], `${t} in the wrong phase`);
  }
});

test('S67 encodeFrame escapes everything that could end or split a line: a name with LF, CR, NUL, quotes, backslash, U+2028 and a lone surrogate gives ONE line with no raw 0x0A, 0x0D or 0x00 before the end', () => {
  const nasty = 'a\nb\rc\u0000d"e\\f\u2028g\u2029h\ud800i\u001b[2Jj\u00e9\u{1F600}';
  const out = encodeFrame({ t: 'challenge', v: 1, nh: bytes(16, 1), name: nasty });
  assert.equal(out.indexOf(0x0a), out.length - 1);
  assert.equal(out.indexOf(0x0d), -1);
  assert.equal(out.indexOf(0x00), -1);
  assert.doesNotThrow(() => new TextDecoder('utf-8', { fatal: true }).decode(out), 'the line is valid UTF-8 even with a lone surrogate in the input');
  const back = classifyLine(out.subarray(0, out.length - 1), { phase: 'pairing' });
  assert.equal(back.kind, 'control');
  assert.equal(back.frame.name.replace('\ud800', '\ufffd'), nasty.replace('\ud800', '\ufffd'));
});

test('S5 encodeFrame refuses a frame it cannot write: an unknown type, a missing field and a byte field of the wrong length throw and write nothing', () => {
  assert.throws(() => encodeFrame({ t: 'zzz' }));
  assert.throws(() => encodeFrame({ t: 'ping' }));
  assert.throws(() => encodeFrame({ t: 'proof', mac: bytes(31, 1) }));
  assert.throws(() => encodeFrame({ t: 'hello', v: 1, m: 'qr', com: K32(1), mac0: bytes(33, 1), name: 'x', port: 49517 }));
  assert.throws(() => encodeFrame({ t: 'bye', reason: 'gone' }));
});

// ---------------------------------------------------------------- ByteLineSplitter
const drain = (sp, chunks) => chunks.flatMap((c) => sp.add(Buffer.from(c)));
const strs = (lines) => lines.map((l) => l.toString('latin1'));

test('S67 splitter: splits at 0x0A only, keeps the partial rest across chunks, and gives empty lines as empty buffers', () => {
  const sp = new ByteLineSplitter({ maxLine: 1000 });
  assert.deepEqual(strs(sp.add(S('one\ntwo\nthr'))), ['one', 'two']);
  assert.equal(sp.pendingBytes, 3);
  assert.deepEqual(strs(sp.add(S('ee'))), []);
  assert.equal(sp.pendingBytes, 5);
  assert.deepEqual(strs(sp.add(S('\n\n\nx'))), ['three', '', '']);
  assert.equal(sp.pendingBytes, 1);
  assert.equal(sp.overflowed, false);
  for (const l of sp.add(S('\n'))) assert.ok(Buffer.isBuffer(l));
  assert.equal(sp.pendingBytes, 0);
  assert.deepEqual(sp.add(Buffer.alloc(0)), []);
});

test('S67 splitter: nothing but 0x0A ends a line (CR, VT, FF, FS/GS/RS, 0x85, U+2028 and U+2029 in UTF-8 stay inside the line); the line bytes are returned unchanged', () => {
  const sp = new ByteLineSplitter({ maxLine: 1000 });
  const inside = Buffer.from([0x61, 0x0d, 0x0b, 0x0c, 0x1c, 0x1d, 0x1e, 0x85, 0xe2, 0x80, 0xa8, 0xe2, 0x80, 0xa9, 0xc2, 0x85, 0x00, 0xff, 0x62]);
  const out = sp.add(Buffer.concat([inside, S('\n')]));
  assert.equal(out.length, 1);
  assert.ok(out[0].equals(inside));
});

test('S67 splitter: any chunking of a byte stream gives the same lines (1,000 seeded random streams, split at random points, including 1-byte chunks)', (t) => {
  const seed = Number(process.env.STOW_TEST_SEED_NUM ?? 20261129);
  t.diagnostic(`seed=${seed}`);
  const r01 = prng(seed);
  const rnd = { int: (n) => Math.floor(r01() * n) };
  for (let i = 0; i < 1000; i++) {
    const n = rnd.int(200);
    const stream = Buffer.from(Array.from({ length: n }, () => (rnd.int(5) === 0 ? 0x0a : rnd.int(256))));
    const expected = [];
    let from = 0;
    for (let j = 0; j < stream.length; j++) if (stream[j] === 0x0a) { expected.push(stream.subarray(from, j)); from = j + 1; }
    const sp = new ByteLineSplitter({ maxLine: 100000 });
    const got = [];
    let pos = 0;
    while (pos < stream.length) { const len = i % 3 === 0 ? 1 : 1 + rnd.int(17); got.push(...sp.add(stream.subarray(pos, pos + len))); pos += len; }
    assert.equal(got.length, expected.length, `stream ${i}`);
    got.forEach((g, j) => assert.ok(g.equals(expected[j]), `stream ${i} line ${j}`));
    assert.equal(sp.pendingBytes, stream.length - from, `stream ${i} pending`);
  }
});

test('S52 S67 splitter: without stripTrailingCr a CR before the LF stays in the line; with it exactly ONE CR immediately before the LF is removed, also when the CR and the LF come in different chunks', () => {
  const plain = new ByteLineSplitter({ maxLine: 100 });
  assert.deepEqual(strs(plain.add(S('a\r\nb\n'))), ['a\r', 'b']);
  const sp = new ByteLineSplitter({ maxLine: 100, stripTrailingCr: true });
  assert.deepEqual(strs(sp.add(S('a\r\n\r\nb\n'))), ['a', '', 'b']);
  assert.deepEqual(strs(sp.add(S('x\r\r\n'))), ['x\r'], 'only one CR');
  assert.deepEqual(strs(sp.add(S('mid\rdle\n'))), ['mid\rdle'], 'a CR inside the line stays');
  assert.deepEqual(strs(sp.add(S('end\r'))), []);
  assert.deepEqual(strs(sp.add(S('\n'))), ['end'], 'CR then LF in two chunks');
  assert.deepEqual(strs(sp.add(S('cr\r'))), []);
  assert.deepEqual(strs(sp.add(S('more\n'))), ['cr\rmore'], 'a CR that is not followed by LF stays');
  assert.deepEqual(strs(sp.add(S('lonely\r'))), []);
  assert.equal(sp.pendingBytes >= 6, true);
});

test('S54 S67 splitter: a line of exactly maxLine bytes is fine, one byte more sets overflowed; a partial rest over maxLine overflows without waiting for the LF', () => {
  const max = 64;
  const a = new ByteLineSplitter({ maxLine: max });
  assert.deepEqual(strs(a.add(Buffer.concat([bytes(max, 0x61), S('\n')]))), ['a'.repeat(max)]);
  assert.equal(a.overflowed, false);
  const b = new ByteLineSplitter({ maxLine: max });
  assert.deepEqual(b.add(Buffer.concat([bytes(max + 1, 0x61), S('\n')])), []);
  assert.equal(b.overflowed, true);
  const c = new ByteLineSplitter({ maxLine: max });
  assert.deepEqual(c.add(bytes(max, 0x61)), []);
  assert.equal(c.overflowed, false, 'exactly maxLine pending is not over');
  assert.deepEqual(c.add(bytes(1, 0x61)), []);
  assert.equal(c.overflowed, true, 'one more pending byte is over, with no LF seen');
  const d = new ByteLineSplitter({ maxLine: max });
  for (let i = 0; i < max + 1; i++) d.add(bytes(1, 0x62));
  assert.equal(d.overflowed, true, 'byte by byte');
});

test('S54 S67 splitter: complete lines that come before the over-long part of the SAME chunk are returned; after the overflow add() returns [] for every later chunk, complete lines included, and the flag stays', () => {
  const sp = new ByteLineSplitter({ maxLine: 16 });
  assert.deepEqual(strs(sp.add(Buffer.concat([S('ok1\nok2\n'), bytes(40, 0x61)]))), ['ok1', 'ok2']);
  assert.equal(sp.overflowed, true);
  assert.deepEqual(sp.add(S('\nlate\n')), []);
  assert.deepEqual(sp.add(S('later\n')), []);
  assert.equal(sp.overflowed, true);
});

test('S52 S67 splitter in resync mode (helper stdin only): an over-long line is dropped up to its LF and the next lines are delivered; overflowed is true only while a line is being dropped and droppedLines counts them', () => {
  const sp = new ByteLineSplitter({ maxLine: 16, resync: true });
  assert.deepEqual(strs(sp.add(S('ok1\n'))), ['ok1']);
  assert.deepEqual(sp.add(bytes(40, 0x61)), []);
  assert.equal(sp.overflowed, true, 'while dropping');
  assert.deepEqual(sp.add(bytes(100, 0x61)), [], 'still dropping, memory stays bounded');
  assert.ok(sp.pendingBytes <= 16, `pendingBytes ${sp.pendingBytes} stays within maxLine while dropping`);
  assert.deepEqual(strs(sp.add(S('tail\nok2\n'))), ['ok2'], 'the rest of the long line is gone, the next line is delivered');
  assert.equal(sp.overflowed, false);
  assert.equal(sp.droppedLines, 1);
  // a long line inside one chunk between two good lines
  assert.deepEqual(strs(sp.add(Buffer.concat([S('a\n'), bytes(30, 0x62), S('\nb\n')]))), ['a', 'b']);
  assert.equal(sp.droppedLines, 2);
  // the default splitter has no resync and droppedLines is 0
  assert.equal(new ByteLineSplitter({ maxLine: 4 }).droppedLines ?? 0, 0);
  // CRLF handling and resync together
  const both = new ByteLineSplitter({ maxLine: 16, resync: true, stripTrailingCr: true });
  assert.deepEqual(strs(drain(both, ['x\r\n', 'y'.repeat(30), '\r\nz\r\n'])), ['x', 'z']);
});
