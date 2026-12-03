// v2.0.0 lane T4 (spec-link S220, S223, S224): the texts of an unreachable or refused phone, of a pairing that went wrong and of a
// one-sided removal are TRUE in every state that produces them. This file pins the table and the properties that make a text true:
//  - an AI text never sends the AI to a terminal it cannot see, never says "turn AI mode on" for a state where that is false, and
//    every command it names is the exact line `npx stow-mcp@<version> <command>` (S196);
//  - `ai.status_causes` agrees with `ai.phone_unreachable` (the same opening, the same repair line);
//  - every pairing failure text names a way forward.
// What would pass for the wrong reason, and how it is closed: a text that is merely long ("Open Stow ... doctor ...") would pass a
// "contains doctor" check, so the exact wording of the three AI texts is pinned (quoted), and the properties run over EVERY AI text
// of the table, so a new text cannot bring the old fault back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TEXTS, TEXT_IDS, text } from '../../src/texts.mjs';

const PKG = 'stow-mcp@0.1.0';
const W = (id) => text(id, { package: PKG, cmd: 'node /x/stow-mcp.mjs', version: '0.1.0', label: 'L', shortId: 'aaaa bbbb', name: 'N', lastUsed: 'x', left: 2, reason: 'r', ids: 'i', path: 'p', text: 't', list: 'l', seconds: 1, port: 1, ip: '1.1.1.1', cidr: 'c', rootA: 'a', rootB: 'b', flag: 'f', have: '1', need: '2', needRows: 1, needColumns: 1 });
const AI_IDS = TEXT_IDS.filter((id) => TEXTS[id].ai);

test('S220 (a) ai.phone_unreachable is exactly the quoted text; it takes the param package; it is an AI text', () => {
  assert.equal(
    W('ai.phone_unreachable'),
    'Tell the user: the phone could not be reached. Open Stow on the phone: it shows if AI mode is on, paused or off and what to do. The phone and this computer must be on the same Wi-Fi. If the Wi-Fi or the router changed, run exactly this line in your own terminal window: npx stow-mcp@0.1.0 doctor. Do not retry.',
  );
  assert.deepEqual([...TEXTS['ai.phone_unreachable'].params], ['package']);
  assert.equal(TEXTS['ai.phone_unreachable'].kind, 'quoted');
  assert.equal(TEXTS['ai.phone_unreachable'].ai, true);
});

test('S220 (b) ai.status_causes agrees with ai.phone_unreachable: same first two sentences, same last two sentences, one extra sentence of causes between them', () => {
  const u = W('ai.phone_unreachable');
  const s = W('ai.status_causes');
  const head = u.slice(0, u.indexOf('The phone and this computer must be on the same Wi-Fi.'));
  const tail = u.slice(u.indexOf('If the Wi-Fi or the router changed'));
  assert.ok(head.endsWith('what to do. '), head);
  assert.ok(s.startsWith(head), 'the same opening');
  assert.ok(s.endsWith(tail), 'the same repair line and the same ending');
  const middle = s.slice(head.length, s.length - tail.length).trim();
  assert.equal(middle, 'The phone and this computer must be on the same Wi-Fi, without guest Wi-Fi, client isolation or a VPN, and this computer needs the local-network permission.');
  assert.deepEqual([...TEXTS['ai.status_causes'].params], ['package']);
  assert.equal(TEXTS['ai.status_causes'].kind, 'quoted');
});

test('S220 (c) ai.link_refused is exactly the quoted text: no terminal to look at, no attack, the exact pairing line, the way to check the list', () => {
  assert.equal(
    W('ai.link_refused'),
    'Tell the user: the secure link to the phone failed. The usual cause is that Stow on the phone was reset, its data was cleared or it was installed again, so it no longer knows this computer. Open Stow on the phone and look at Stow > Computers: if this computer is not in the list, pair again with exactly this line in your own terminal window: npx stow-mcp@0.1.0 connect. If it is in the list and nothing was reset, do not use this link. Do not retry.',
  );
  assert.deepEqual([...TEXTS['ai.link_refused'].params], ['package']);
  assert.equal(TEXTS['ai.link_refused'].kind, 'quoted');
});

test('S220 no AI text sends the AI to a message "printed in the terminal" or to "the terminal" that an AI client hides, and none says "pretending"', () => {
  for (const id of AI_IDS) {
    const t = W(id);
    assert.ok(!/printed in the terminal|Look at the message|look at the terminal/i.test(t), `${id}: ${t}`);
    assert.ok(!/pretend/i.test(t), `${id}: an AI text never talks of an attack`);
  }
});

test('S220 / S196 every command an AI text names is the exact line "npx stow-mcp@<version> <command>" (connect, doctor or install), introduced by "exactly this line in your own terminal window"', () => {
  for (const id of AI_IDS) {
    const t = TEXTS[id].wording;
    const mentionsRun = /\b(doctor|connect again|pair again|install)\b/.test(t) && /npx/.test(t);
    if (!mentionsRun) continue;
    for (const m of t.matchAll(/npx ([^ ]+) ([a-z-]+)/g)) {
      assert.equal(m[1], '{package}', `${id}: the package is the exact pinned name`);
      assert.match(m[2], /^(connect|doctor|install)$/, `${id}: ${m[0]}`);
    }
    assert.match(t, /exactly this line in your own terminal window: npx \{package\}/, `${id}: the line is introduced the same way`);
  }
});

test('S220 a state where "turn AI mode on" would be false does not get it: ai.phone_unreachable and ai.status_causes and ai.link_refused never say "turn AI mode on"', () => {
  for (const id of ['ai.phone_unreachable', 'ai.status_causes', 'ai.link_refused']) {
    assert.ok(!/turn AI mode on/i.test(W(id)), id);
  }
});

test('S220 the same state-independent advice is in every unreachable text: open Stow on the phone first, and the doctor line is the LAST thing before "Do not retry."', () => {
  for (const id of ['ai.phone_unreachable', 'ai.status_causes']) {
    const t = W(id);
    assert.ok(t.indexOf('Open Stow on the phone') < t.indexOf('doctor'), id);
    assert.ok(t.endsWith('npx stow-mcp@0.1.0 doctor. Do not retry.'), id);
  }
});

const FAILED = TEXT_IDS.filter((id) => /^connect\.failed_/.test(id) || id === 'connect.reverse_failed');
test('S223 every pairing failure text names a way forward (run the command again, update Stow, press P or remove the computer in Stow > Computers)', () => {
  assert.ok(FAILED.length >= 7, FAILED.join(',')); // the 7 ids: failed_timeout, _cancelled, _codes, _protocol, _store, _phone_closed and reverse_failed; S223 names no count
  for (const id of FAILED) {
    assert.match(W(id), /\b(Run the command again|Update Stow|Press P|remove this computer in Stow > Computers)\b/, `${id}: ${W(id)}`);
  }
});

test('S223 connect.failed_cancelled and connect.failed_phone_closed are exactly the quoted words of the table and say that nothing was saved', () => {
  assert.equal(W('connect.failed_cancelled'), 'Pairing cancelled. Nothing was saved on this computer. Run the command again to pair.');
  assert.equal(W('connect.failed_phone_closed'), 'The phone closed the connection. Pairing stopped and nothing was saved. Run the command again and scan the new code.');
});

test('S224 (a) cmd.remove_also_phone says WHY (the phone was not told, it still lists this computer) and WHERE to remove it', () => {
  const t = W('cmd.remove_also_phone');
  assert.equal(t, 'The phone was not told, so it still lists this computer. When the phone is on, open Stow > Computers, choose this computer and remove it there.');
  assert.equal(TEXTS['cmd.remove_also_phone'].kind, 'quoted');
});
