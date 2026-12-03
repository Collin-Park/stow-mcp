// Group "helper": the local tools list (api-link-v1 7.4, spec 3.5, 3.6). Rules S150, S151 (catalog half).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ToolsCatalog, checkToolsJson, buildCatalog } from '../../src/tools_catalog.mjs';
import { STATUS_TOOL } from '../../src/status_tool.mjs';
import { StowError } from '../../src/errors.mjs';
import { TOOL_FIXTURE } from './support/misc.mjs';

const fixture = () => structuredClone(TOOL_FIXTURE);
const ok = (j) => checkToolsJson(j);
const fails = (j, label) => { const r = checkToolsJson(j); assert.equal(r.ok, false, label); assert.equal(typeof r.reason, 'string'); assert.ok(r.reason.length > 0); };

// The object the spec writes in 3.6, byte for byte after parsing.
const SPEC_STATUS_TOOL = JSON.parse(`{"name": "stow_status", "title": "Stow connection status", "description": "Checks whether the phone running Stow can be reached from this computer right now. Reports \\"reachable\\" or the likely causes. Reads nothing from the phone.", "inputSchema": {"type": "object", "properties": {}}}`);

test('S150 STATUS_TOOL equals the object of spec 3.6 after parsing, with no outputSchema and no annotations', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(STATUS_TOOL)), SPEC_STATUS_TOOL);
  assert.equal(Object.hasOwn(STATUS_TOOL, 'outputSchema'), false);
  assert.equal(Object.hasOwn(STATUS_TOOL, 'annotations'), false);
});

test('S150 the real src/tools.json passes the build checks and holds no stow_status', () => {
  const real = JSON.parse(readFileSync(new URL('../../src/tools.json', import.meta.url), 'utf8'));
  assert.deepEqual(ok(real), { ok: true });
  assert.ok(real.tools.length > 0);
  assert.ok(!real.tools.some((t) => t.name === 'stow_status'));
});

test('S150 a valid file passes', () => {
  assert.deepEqual(ok(fixture()), { ok: true });
});

test('S150 names of 1 to 64 characters of letters, digits, underscore, dot and hyphen pass', () => {
  for (const name of ['a', 'a.b-c_D9', 'x'.repeat(64), '9']) {
    const j = fixture(); j.tools[0].name = name;
    assert.deepEqual(ok(j), { ok: true }, name);
  }
});

for (const [label, name] of Object.entries({ empty: '', space: 'a b', 'too long': 'x'.repeat(65), 'non ASCII': 'naïve', slash: 'a/b', 'trailing space': 'a ', newline: 'a\nb', number: 7, null: null, array: ['a'] })) {
  test(`S150 a bad tool name (${label}) fails`, () => {
    const j = fixture(); j.tools[0].name = name;
    fails(j, label);
  });
}

test('S150 the name stow_status fails', () => {
  const j = fixture(); j.tools.push({ name: 'stow_status', description: 'x', inputSchema: { type: 'object' } });
  fails(j, 'stow_status');
});

for (const key of ['icons', '_meta', 'execution', 'extra']) {
  test(`S150 a tool object with the extra key ${key} fails`, () => {
    const j = fixture(); j.tools[0][key] = {};
    fails(j, key);
  });
}

test('S150 the allowed tool keys name, title, description, inputSchema, outputSchema, annotations all pass', () => {
  const j = fixture();
  j.tools[0] = { name: 'a', title: 'A', description: 'd', inputSchema: { type: 'object' }, outputSchema: { type: 'object' }, annotations: { readOnlyHint: true } };
  assert.deepEqual(ok(j), { ok: true });
});

test('S150 a nextCursor in the file fails', () => {
  const j = fixture(); j.nextCursor = 'abc';
  fails(j, 'nextCursor');
});

for (const [label, bad] of Object.entries({ null: null, array: [], string: 'x', 'no tools': {}, 'tools not an array': { tools: {} }, 'tool not an object': { tools: ['x'] } })) {
  test(`S150 a file that is ${label} fails`, () => fails(bad, label));
}

test('S150 a description of 8192 bytes passes and 8193 fails', () => {
  const a = fixture(); a.tools[0].description = 'a'.repeat(8192);
  assert.deepEqual(ok(a), { ok: true });
  const b = fixture(); b.tools[0].description = 'a'.repeat(8193);
  fails(b, 'description 8193');
});

test('S150 a file over 256 KiB fails', () => {
  const j = fixture();
  j.tools = Array.from({ length: 40 }, (_, i) => ({ name: `tool_${i}`, description: 'a'.repeat(7000), inputSchema: { type: 'object' } }));
  assert.ok(JSON.stringify(j).length > 256 * 1024);
  fails(j, 'over 256 KiB');
  j.tools = j.tools.slice(0, 30);
  assert.ok(JSON.stringify(j).length < 256 * 1024);
  assert.deepEqual(ok(j), { ok: true });
});

// every string anywhere: Cc, Cf, Zl, Zp, Co, Cs fail the build
const BAD_CHARS = { 'NUL-ish control U+0001': '\u0001', bell: '\u0007', DEL: '\u007f', 'C1 U+0085': '\u0085', 'zero width U+200B': '​', 'bidi U+202E': '‮', 'isolate U+2066': '⁦', 'tag U+E0041': '\u{E0041}', 'soft hyphen': '­', BOM: '﻿', 'line sep U+2028': ' ', 'para sep U+2029': ' ', 'private use U+E000': '\u{E000}', 'lone surrogate': '\ud800' };
const PLACES = {
  'tool description': (j, v) => { j.tools[0].description = `a${v}b`; },
  title: (j, v) => { j.tools[1].title = `a${v}b`; },
  'tool name': (j, v) => { j.tools[0].name = `a${v}b`; },
  'property description': (j, v) => { j.tools[0].inputSchema.properties.path.description = `a${v}b`; },
  'enum value': (j, v) => { j.tools[0].inputSchema.properties.path.enum = ['ok', `a${v}b`]; },
  'default value': (j, v) => { j.tools[0].inputSchema.properties.path.default = `a${v}b`; },
  'schema key': (j, v) => { j.tools[0].inputSchema.properties[`k${v}`] = { type: 'string' }; },
  'annotation string': (j, v) => { j.tools[1].annotations = { note: `a${v}b` }; },
  'outputSchema value': (j, v) => { j.tools[2].outputSchema = { type: 'object', description: `a${v}b` }; },
};
for (const [pl, put] of Object.entries(PLACES)) {
  for (const [cl, ch] of Object.entries(BAD_CHARS)) {
    test(`S150 ${cl} in ${pl} fails the build`, () => {
      const j = fixture(); put(j, ch);
      fails(j, `${cl} in ${pl}`);
    });
  }
}

test('S150 a newline and a tab are allowed inside a tool description and nowhere else', () => {
  const a = fixture(); a.tools[0].description = 'line one\nline two\tindented';
  assert.deepEqual(ok(a), { ok: true });
  for (const put of [(j) => { j.tools[1].title = 'a\nb'; }, (j) => { j.tools[1].title = 'a\tb'; }, (j) => { j.tools[0].name = 'a\tb'; }, (j) => { j.tools[0].inputSchema.properties.path.enum = ['a\nb']; }]) {
    const j = fixture(); put(j);
    fails(j, 'newline or tab outside a description');
  }
});

test('S150 ordinary Unicode (letters, emoji, accents, CJK, NBSP) in a description passes', () => {
  const j = fixture(); j.tools[0].description = 'Liste des fichiers ✓ 日本語 \u{1F600} café ok';
  assert.deepEqual(ok(j), { ok: true });
});

// ---- ToolsCatalog / buildCatalog

test('S150 buildCatalog.list() is the core tools in file order, then stow_status, equal to the file objects after parsing', () => {
  const j = fixture();
  const cat = buildCatalog(j);
  const list = cat.list();
  assert.deepEqual(JSON.parse(JSON.stringify(list)), [...j.tools, SPEC_STATUS_TOOL]);
  assert.deepEqual(list.map((t) => t.name), ['list_dir', 'stat', 'read_text', 'stow_status']);
});

test('S150 buildCatalog keeps every key of a tool (title, outputSchema, annotations) and adds none', () => {
  const j = fixture();
  const list = buildCatalog(j).list();
  assert.deepEqual(Object.keys(list[1]).sort(), ['annotations', 'description', 'inputSchema', 'name', 'title']);
  assert.deepEqual(Object.keys(list[2]).sort(), ['description', 'inputSchema', 'name', 'outputSchema']);
  assert.ok(!('nextCursor' in list));
});

test('S151 has() and isForwarded(): core tools are forwarded, stow_status is answered by the helper, everything else is unknown', () => {
  const cat = buildCatalog(fixture());
  for (const n of ['list_dir', 'stat', 'read_text']) { assert.equal(cat.has(n), true, n); assert.equal(cat.isForwarded(n), true, n); }
  assert.equal(cat.has('stow_status'), true);
  assert.equal(cat.isForwarded('stow_status'), false);
  for (const n of ['', 'LIST_DIR', 'list_dir ', 'delete', 'constructor', 'toString', '__proto__', 'hasOwnProperty', undefined, null, 5]) {
    assert.equal(cat.has(n), false, String(n));
    assert.equal(cat.isForwarded(n), false, String(n));
  }
});

test('S150 buildCatalog throws StowError tools_json_invalid for a file that fails the checks', () => {
  const j = fixture(); j.tools[0].name = 'bad name';
  assert.throws(() => buildCatalog(j), (e) => e instanceof StowError && e.code === 'tools_json_invalid');
});

test('S150 the ToolsCatalog constructor takes the same two inputs and lists core tools first', () => {
  const j = fixture();
  const cat = new ToolsCatalog({ tools: j.tools, statusTool: STATUS_TOOL });
  assert.deepEqual(cat.list().map((t) => t.name), ['list_dir', 'stat', 'read_text', 'stow_status']);
});
