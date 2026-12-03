// S190 (int round 3, R13): the AI text for a connection the phone did not approve is exact. Device runs: after a connect prompt that
// nobody answered, the next calls were refused for 10 minutes at once, and the old text sent the person to a prompt that was not there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TEXTS, BYE_TEXT, text } from '../../src/texts.mjs';

const EXACT =
  'Tell the user: the phone did not approve this connection. In Stow, open AI mode, choose this computer and tap Let it connect now, then ask again. Do not retry.';

test('S190 ai.not_approved is the exact new wording', () => {
  assert.equal(TEXTS['ai.not_approved'].wording, EXACT);
});

test('S190 text("ai.not_approved") prints that wording and nothing else', () => {
  assert.equal(text('ai.not_approved'), EXACT);
});

test('S190 it is still an AI text with no parameter: starts "Tell the user:", ends "Do not retry."', () => {
  const e = TEXTS['ai.not_approved'];
  assert.equal(e.ai, true);
  assert.deepEqual([...e.params], []);
  assert.ok(e.wording.startsWith('Tell the user: '));
  assert.ok(e.wording.endsWith(' Do not retry.'));
});

test('S190 the old instruction (answer a prompt) is gone, and the action that works is named with its exact button text', () => {
  const w = TEXTS['ai.not_approved'].wording;
  assert.ok(!/answer the prompt/i.test(w), 'no prompt to answer exists in this state');
  assert.ok(w.includes('Let it connect now'), 'the button of the phone');
  assert.ok(w.includes('open AI mode'), 'where the button is');
});

test('S190 the text carries no name, address or number (nothing of the phone or the computer)', () => {
  const w = TEXTS['ai.not_approved'].wording;
  assert.ok(!/\d/.test(w), 'no digit');
  assert.ok(!/[{}]/.test(w), 'no placeholder');
});

test('S190 bye not_approved is still the one that maps to it, and no other bye reason does', () => {
  assert.equal(BYE_TEXT.not_approved, 'ai.not_approved');
  for (const [reason, id] of Object.entries(BYE_TEXT)) if (reason !== 'not_approved') assert.notEqual(id, 'ai.not_approved', reason);
});
