// Group "helper": texts (api-link-v1 6.7, spec 3.7). Rules S146, S32 (sanitizers), S71, S103 (text side).
import test from 'node:test';
import assert from 'node:assert/strict';
import { TEXTS, TEXT_IDS, REASON_TEXT, BYE_TEXT, DIAL_ERROR_TEXT, text } from '../../src/texts.mjs';
import { sanitizeLabel, sanitizeProgress } from '../../src/sanitize.mjs';
import { StowError } from '../../src/errors.mjs';
import { C } from '../../src/constants.mjs';

const PLACEHOLDER = /\{([A-Za-z]+)\}/g;

// Strings the spec quotes word for word (terminal and AI texts). A change to any of them must be a spec change.
const QUOTED = {
  'connect.not_terminal': 'Run this in your own terminal window, not through your AI, because it shows a code only you should see. Run exactly this line there: npx {package} connect',
  'install.not_terminal': 'Run this in your own terminal window, not through your AI. Run exactly this line there: npx {package} install',
  'env.run_location': 'This copy is not at its private install location. Run exactly this line, then use the command it prints: npx {package} install',
  'connect.using_wifi': 'Using Wi-Fi {ip} port {port}',
  'connect.firewall_hint': 'If a firewall window appears, allow Node on PRIVATE networks only, never Public',
  'connect.firewall_hint_darwin': 'If macOS asks whether node may accept incoming connections, click Allow.',
  'connect.firewall_hint_linux': 'If this computer has a firewall, allow node to receive connections on your home network.',
  'connect.offer_reverse': 'Phone cannot connect? Press P.',
  'connect.phone_prompt': 'Phone: {name}, id {shortId}. Type the 6 digits shown on THAT phone (never into your AI chat):',
  'connect.replace_ask': 'Replace {label} (last used {lastUsed})? [y/N]',
  'connect.paired_tested': 'Paired with {name}. The link works.',
  'connect.paired_untested': 'Paired, not tested. Run {cmd} doctor after fixing the causes below.',
  'connect.next_step': 'Restart your AI client, then ask: what is on my phone?',
  'run.waking': 'Waking the phone...',
  'run.searching': 'Looking for the phone on {cidr}...',
  'run.not_found': 'The phone was not found. Open Stow and look at AI mode: if this computer is not in the list, connect it again with: {cmd} connect; if AI mode is off, turn it on. Then run: {cmd} doctor', // v2.0.3 S231 (the old advice named one way only)
  'run.waiting_approval': 'Waiting for approval on the phone...',
  'run.removed': 'This phone removed this computer. Run {cmd} connect to pair again.',
  'cmd.remove_also_phone': 'The phone was not told, so it still lists this computer. When the phone is on, open Stow > Computers, choose this computer and remove it there.', // v2.0.0 T4 S224 (was: Also remove this computer in Stow > Computers)
  'ai.phone_unreachable': 'Tell the user: the phone could not be reached. Open Stow on the phone: it shows if AI mode is on, paused or off and what to do. The phone and this computer must be on the same Wi-Fi. If the Wi-Fi or the router changed, run exactly this line in your own terminal window: npx {package} doctor. Do not retry.', // S220 (a)
  'ai.status_causes': 'Tell the user: the phone could not be reached. Open Stow on the phone: it shows if AI mode is on, paused or off and what to do. The phone and this computer must be on the same Wi-Fi, without guest Wi-Fi, client isolation or a VPN, and this computer needs the local-network permission. If the Wi-Fi or the router changed, run exactly this line in your own terminal window: npx {package} doctor. Do not retry.', // S220 (b)
  'ai.link_refused': 'Tell the user: the secure link to the phone failed. The usual cause is that Stow on the phone was reset, its data was cleared or it was installed again, so it no longer knows this computer. Open Stow on the phone and look at Stow > Computers: if this computer is not in the list, pair again with exactly this line in your own terminal window: npx {package} connect. If it is in the list and nothing was reset, do not use this link. Do not retry.', // S220 (c)
  'connect.failed_cancelled': 'Pairing cancelled. Nothing was saved on this computer. Run the command again to pair.', // S223
  'connect.failed_phone_closed': 'The phone closed the connection. Pairing stopped and nothing was saved. Run the command again and scan the new code.', // S223
  'cmd.remove_confirm': 'Remove {label}, id {shortId}? [y/N]',
  'cmd.remove_cancelled': 'Nothing was removed.',
  'ai.rate_limited': 'Tell the user: Stow is busy. Wait 10 seconds, then try once more.',
  'ai.update_phone': 'Tell the user: update Stow on the phone. Do not retry.',
  'ai.link_lost': 'Tell the user: Phone link lost. Open Stow and look at AI mode: if it is off, turn it on; if this computer is not in the list, connect it again with exactly this line in your own terminal window: npx {package} connect. Do not run it for the user. Do not retry.',
  'ai.phone_removed': 'Tell the user: the phone removed this computer. To pair again, run exactly this line in your own terminal window: npx {package} connect. Do not run it for the user. Do not retry.',
  'ai.update_helper': 'Tell the user: the Stow connector on this computer and Stow on the phone do not match. In Stow, open AI mode and choose this computer: it shows the exact lines. Run only those lines in your own terminal window. Do not run another package. Do not retry.',
  'ai.reachable': 'Stow is reachable. Next, call list_dir with "/" to see the folders you may use.',
};

const REQUIRED_IDS = [
  'connect.not_terminal', 'install.not_terminal', 'env.risky_node_options', 'env.node_too_old', 'connect.choose_address', 'connect.address_refused',
  'connect.using_wifi', 'connect.firewall_hint', 'connect.firewall_hint_darwin', 'connect.firewall_hint_linux', 'connect.countdown', 'connect.offer_reverse', 'connect.window_too_small',
  'connect.phone_prompt', 'connect.code_wrong', 'connect.code_malformed', 'connect.code_repeat', 'connect.reverse_ask_address',
  'connect.reverse_dialing', 'connect.reverse_failed', 'connect.failed_timeout', 'connect.failed_cancelled', 'connect.failed_codes',
  'connect.failed_protocol', 'connect.failed_store', 'connect.failed_phone_closed', 'connect.replace_ask', 'connect.leftover_deleted',
  'connect.testing_link', 'connect.paired_tested', 'connect.paired_untested', 'connect.causes', 'connect.next_step', 'connect.config_ask',
  'run.waking', 'run.searching', 'run.not_found', 'run.waiting_approval', 'run.handshake_failed', 'run.removed', 'run.helper_too_old',
  'ai.phone_unreachable', 'ai.ai_mode_off', 'ai.phone_removed', 'ai.view_only', 'ai.too_many_windows', 'ai.link_refused', 'ai.update_helper',
  'ai.waiting_approval', 'ai.not_approved', 'ai.byte_cap', 'ai.rate_limited', 'ai.too_large', 'ai.generic', 'ai.unknown_tool',
  'ai.update_phone', 'ai.status_causes', 'ai.link_lost', 'ai.reachable', 'cmd.list_header', 'cmd.remove_done', 'cmd.remove_also_phone',
  'cmd.remove_confirm', 'cmd.remove_cancelled', 'cmd.remove_unknown', 'cmd.set_address_done', 'cmd.uninstall_done', 'cmd.firewall_removal',
  'cmd.doctor_ok', 'cmd.doctor_mcpjson_warning', 'cmd.version_unknown', 'env.run_location', 'store.root_mismatch', 'usage.text',
];

test('S146 the text table holds every id the API names', () => {
  for (const id of REQUIRED_IDS) assert.ok(Object.hasOwn(TEXTS, id), `missing text id ${id}`);
  assert.deepEqual([...TEXT_IDS].sort(), Object.keys(TEXTS).sort());
});

test('S146 every quoted entry is pinned word for word and is marked quoted', () => {
  for (const [id, wording] of Object.entries(QUOTED)) {
    assert.equal(TEXTS[id].wording, wording, id);
  }
  // cmd.remove_cancelled is worded by the spec but the API marks it a snapshot: its wording is pinned above, its kind is not.
  for (const id of Object.keys(QUOTED)) if (id !== 'cmd.remove_cancelled') assert.equal(TEXTS[id].kind, 'quoted', `${id} must be kind quoted`);
});

test('S146 connect.config_ask asks "Write this? [y/N]" and carries the exact text to be written', () => {
  assert.ok(TEXTS['connect.config_ask'].wording.includes('Write this? [y/N]'));
  assert.deepEqual([...TEXTS['connect.config_ask'].params], ['text']);
  assert.ok(TEXTS['connect.config_ask'].wording.includes('{text}'));
});

// v1.9.2 (S198) changed this test: the sentence no longer ends the run, it asks for a larger window and waits. The exact wording is pinned in v192_terminal.test.mjs.
test('S146 connect.window_too_small contains "Make this window larger" (S135, S198)', () => {
  assert.ok(TEXTS['connect.window_too_small'].wording.includes('Make this window larger'));
});

test('S146 declared params of every entry are exactly the placeholders of its wording', () => {
  for (const [id, e] of Object.entries(TEXTS)) {
    const found = [...e.wording.matchAll(PLACEHOLDER)].map((m) => m[1]);
    assert.deepEqual([...new Set(found)].sort(), [...e.params].sort(), id);
  }
});

// P46 (S189) changed this test: ai.reachable is the success text and says what to call next. It is the second exception.
test('S146 every AI text starts with "Tell the user:" and ends with "Do not retry." except ai.rate_limited (P22) and ai.reachable (P46)', () => {
  for (const [id, e] of Object.entries(TEXTS)) {
    if (!e.ai) continue;
    if (id === 'ai.reachable') {
      assert.ok(!e.wording.startsWith('Tell the user:') && !e.wording.includes('Do not retry'), 'ai.reachable has neither the prefix nor the suffix');
      continue;
    }
    assert.ok(e.wording.startsWith('Tell the user:'), `${id} prefix`);
    if (id === 'ai.rate_limited') assert.ok(!e.wording.endsWith('Do not retry.'), 'ai.rate_limited must NOT end with Do not retry.');
    else assert.ok(e.wording.endsWith('Do not retry.'), `${id} suffix`);
  }
});

test('S146 ai.rate_limited and ai.reachable are the ONLY AI texts without "Do not retry."', () => {
  const without = Object.entries(TEXTS).filter(([, e]) => e.ai && !e.wording.endsWith('Do not retry.')).map(([id]) => id);
  assert.deepEqual(without.sort(), ['ai.rate_limited', 'ai.reachable']);
});

test('S146 ids starting with "ai." are exactly the entries flagged ai, and no other entry says "Tell the user"', () => {
  for (const [id, e] of Object.entries(TEXTS)) {
    assert.equal(e.ai, id.startsWith('ai.'), id);
    if (!e.ai) assert.ok(!e.wording.includes('Tell the user'), `${id} is a terminal text and must not carry the AI prefix`);
  }
});

// v1.9.1 (S196) changed this test: the two AI texts that hold the exact connect line carry the param `package` (the helper's own name and version, never peer text).
test('S146 AI texts carry no params (they are fixed strings, no peer text can enter) except package in ai.phone_removed, ai.link_lost (S196), ai.phone_unreachable, ai.status_causes and ai.link_refused (S220)', () => {
  for (const [id, e] of Object.entries(TEXTS)) if (e.ai) assert.deepEqual([...e.params], ['ai.phone_removed', 'ai.link_lost', 'ai.phone_unreachable', 'ai.status_causes', 'ai.link_refused'].includes(id) ? ['package'] : [], id);
});

test('S146 no entry prints a bare "stow-mcp <command>" (follow-up commands are <cmd> forms)', () => {
  const bare = /(^|\s)stow-mcp\s+(connect|run|list|remove|set-address|doctor|trust-tools|install|uninstall)/;
  for (const [id, e] of Object.entries(TEXTS)) assert.ok(!bare.test(e.wording), id);
});

test('S146 every entry that names a follow-up command uses the cmd placeholder', () => {
  for (const id of ['run.not_found', 'run.removed', 'connect.paired_untested', 'run.handshake_failed', 'cmd.remove_unknown']) {
    assert.deepEqual([...TEXTS[id].params].includes('cmd'), true, id);
  }
});

test('S146 snapshot entries carry no key, fingerprint or hex placeholder', () => {
  for (const [id, e] of Object.entries(TEXTS)) {
    assert.ok(!/fingerprint|\bfp[HP]?\b|keyPem|BEGIN/i.test(e.wording), id);
  }
});

test('S71 run.handshake_failed starts with the common harmless causes and ends with the attack sentence', () => {
  const w = TEXTS['run.handshake_failed'].wording;
  const causes = w.search(/reset|replaced|removed this computer/);
  const attack = w.search(/pretending to be your phone/);
  assert.ok(causes >= 0 && attack >= 0, 'both parts present');
  assert.ok(causes < attack, 'common causes come before the attack sentence');
  assert.ok(w.trimEnd().endsWith('Run {cmd} doctor.') || /doctor\.$/.test(w.trimEnd()), 'ends with the doctor instruction');
});

test('S146 REASON_TEXT maps each reason of spec 3.7 and nothing else', () => {
  assert.deepEqual({ ...REASON_TEXT }, {
    rate_limited: 'ai.rate_limited', too_large: 'ai.too_large', byte_cap: 'ai.byte_cap', view_only: 'ai.view_only', unknown_tool: 'ai.update_phone',
  });
});

test('S146 BYE_TEXT maps the six bye reasons as spec 3.7 says', () => {
  assert.deepEqual({ ...BYE_TEXT }, {
    not_approved: 'ai.not_approved', removed: 'ai.phone_removed', shutdown: 'ai.ai_mode_off', busy: 'ai.too_many_windows',
    version: 'ai.update_helper', helper_too_old: 'ai.update_helper',
  });
});

test('S146 DIAL_ERROR_TEXT maps every dial error code as spec 3.7 says', () => {
  assert.deepEqual({ ...DIAL_ERROR_TEXT }, {
    dial_pin: 'ai.link_refused', dial_tls: 'ai.link_refused', dial_no_ready: 'ai.waiting_approval', dial_refused: 'ai.phone_unreachable',
    dial_unreachable: 'ai.phone_unreachable', dial_timeout: 'ai.phone_unreachable', dial_closed: 'ai.link_lost', link_protocol: 'ai.generic',
  });
});

test('S146 every mapped text id exists and is an AI text', () => {
  for (const table of [REASON_TEXT, BYE_TEXT, DIAL_ERROR_TEXT]) {
    for (const id of Object.values(table)) { assert.ok(TEXTS[id], id); assert.equal(TEXTS[id].ai, true, id); }
  }
});

// ---- text() ----

test('S146 text() fills each placeholder', () => {
  assert.equal(text('connect.using_wifi', { ip: '192.168.1.23', port: 49517 }), 'Using Wi-Fi 192.168.1.23 port 49517');
  assert.equal(text('connect.phone_prompt', { name: 'Galaxy S22', shortId: '7a31 90bb' }),
    'Phone: Galaxy S22, id 7a31 90bb. Type the 6 digits shown on THAT phone (never into your AI chat):');
  assert.equal(text('cmd.remove_confirm', { label: 'Galaxy S22', shortId: '3f9a c012' }), 'Remove Galaxy S22, id 3f9a c012? [y/N]');
});

test('S146 text() of an entry without placeholders returns its wording', () => {
  assert.equal(text('run.waking'), 'Waking the phone...');
  assert.equal(text('ai.rate_limited'), QUOTED['ai.rate_limited']);
});

test('S146 text() with cmd prints "<cmd> doctor" as given', () => {
  const cmd = '"/usr/local/bin/node" "/home/u/.local/state/stow-mcp/app/0.1.0/bin/stow-mcp.mjs"';
  assert.equal(text('run.not_found', { cmd }), `The phone was not found. Open Stow and look at AI mode: if this computer is not in the list, connect it again with: ${cmd} connect; if AI mode is off, turn it on. Then run: ${cmd} doctor`);
});

test('S146 text() throws StowError unknown_text for an id that is not in the table', () => {
  for (const id of ['nope', '', 'ai.nothing', 'ai.generic ']) {
    assert.throws(() => text(id), (e) => e instanceof StowError && e.code === 'unknown_text', id);
  }
});

test('S146 text() does not find ids through the prototype chain', () => {
  for (const id of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    assert.throws(() => text(id), (e) => e instanceof StowError && e.code === 'unknown_text', id);
  }
});

test('S146 text() throws StowError text_param when a param is missing', () => {
  assert.throws(() => text('connect.using_wifi', { ip: '10.0.0.1' }), (e) => e instanceof StowError && e.code === 'text_param');
  assert.throws(() => text('cmd.remove_confirm'), (e) => e instanceof StowError && e.code === 'text_param');
  assert.throws(() => text('run.removed', { cmd: undefined }), (e) => e instanceof StowError && e.code === 'text_param');
});

test('S146 text() inserts a param value literally: no $-pattern and no second pass', () => {
  assert.equal(text('connect.paired_tested', { name: '$&' }), 'Paired with $&. The link works.');
  assert.equal(text('connect.paired_tested', { name: '$1$`$\'' }), 'Paired with $1$`$\'. The link works.');
  assert.equal(text('run.removed', { cmd: '{cmd}' }), 'This phone removed this computer. Run {cmd} connect to pair again.');
  assert.equal(text('cmd.remove_confirm', { label: '{shortId}', shortId: 'x' }), 'Remove {shortId}, id x? [y/N]');
});

test('S146 text() accepts the number 0 as a param', () => {
  assert.equal(text('connect.code_wrong', { left: 0 }), TEXTS['connect.code_wrong'].wording.replace('{left}', '0'));
});

// ---- sanitizers (S32, S64) ----

const LABEL_TABLE = [
  ['Galaxy S22', 'Galaxy S22'],
  ["Sam's Pixel", "Sam's Pixel"],
  ['a-b_c.d', 'a-b_c.d'],
  ['a\u001b[2Jb', 'a2Jb'],
  ['x\ny', 'xy'],
  ['x\ty', 'xy'],
  ['x‮y', 'xy'],
  ['a​b', 'ab'],
  ['a b', 'ab'],
  ['a　b', 'ab'],
  ['a  b', 'a b'],
  ['   a   ', 'a'],
  ['', 'Unnamed'],
  ['     ', 'Unnamed'],
  ['\u{1F600}\u{1F600}', 'Unnamed'],
  ['a\u{1F600}b', 'ab'],
  ['It’s', 'Its'],
  ['a+b', 'ab'],
  ['é', 'é'],
  ['é', 'e'],
  ['٣٢', '٣٢'],
  ['\ud800abc', 'abc'],
  ['a'.repeat(200), 'a'.repeat(32)],
  ['日'.repeat(40), '日'.repeat(32)],
  ['\u{20000}'.repeat(40), '\u{20000}'.repeat(32)],
  [`${'a'.repeat(31)} b`, 'a'.repeat(31)],
];
for (const [raw, want] of LABEL_TABLE) {
  test(`S32 sanitizeLabel(${JSON.stringify(raw).slice(0, 40)}) = ${JSON.stringify(want).slice(0, 40)}`, () => {
    assert.equal(sanitizeLabel(raw), want);
  });
}

test('S32 sanitizeLabel uses the constant "Unnamed" for an empty result', () => {
  assert.equal(C.labelEmpty, 'Unnamed');
  assert.equal(sanitizeLabel('\u001b\u001b'), C.labelEmpty);
});

test('S32 fuzz: sanitizeLabel output only holds allowed characters and is at most 32 code points (seed printed)', () => {
  const seed = 0x5eed1;
  console.log(`# sanitizeLabel fuzz seed ${seed}`);
  let a = seed >>> 0;
  const rnd = () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; };
  const pool = ['a', 'Z', '5', ' ', '.', '_', "'", '-', '\u001b', '[', '\n', '\t', '‮', '​', '\u{1F600}', '́', 'é', '日', '\ud800', '　', ' ', '+', '%', '’', '\u0085', ' '];
  const allowed = /^[\p{L}\p{Nd} ._'-]*$/u;
  for (let i = 0; i < 2000; i++) {
    const len = Math.floor(rnd() * 80);
    let s = '';
    for (let j = 0; j < len; j++) s += pool[Math.floor(rnd() * pool.length)];
    const out = sanitizeLabel(s);
    assert.ok(allowed.test(out) || out === 'Unnamed', `bad output for input #${i}: ${JSON.stringify(out)}`);
    assert.ok([...out].length <= 32, `too long for input #${i}`);
    assert.ok(out === out.trim() && !out.includes('  '), `spacing for input #${i}`);
    assert.ok(out.length > 0, `empty output for input #${i}`);
  }
});

const PROGRESS_TABLE = [
  ['Reading \u001b[2Jfile‮.txt', 'Reading [2Jfile.txt'],
  ['Done ✓ — 3 files (100%)', 'Done ✓ — 3 files (100%)'],
  ['é​‮\u{1F600}\u{E0041}', 'é\u{1F600}'],
  ['a'.repeat(200), 'a'.repeat(128)],
  ['\u{1F600}'.repeat(200), '\u{1F600}'.repeat(128)],
  ['a\nb\tc', 'abc'],
  ['a b c', 'abc'],
  ['a\u{E000}b', 'ab'],
  ['a\ud800b', 'ab'],
  ['a b', 'a b'],
  ['a\u0085b', 'ab'],
  ['a﻿b', 'ab'],
  ['a­b', 'ab'],
  ['a‍b', 'ab'],
  ['', ''],
];
for (const [raw, want] of PROGRESS_TABLE) {
  test(`S64 sanitizeProgress(${JSON.stringify(raw).slice(0, 40)})`, () => {
    assert.equal(sanitizeProgress(raw), want);
  });
}

test('S64 sanitizeProgress cuts by code points after removing, so removed characters do not use up the 128', () => {
  const raw = `${'​'.repeat(50)}${'a'.repeat(200)}`;
  assert.equal(sanitizeProgress(raw), 'a'.repeat(128));
  assert.equal(C.progressMessageMax, 128);
});
