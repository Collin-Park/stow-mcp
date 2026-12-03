// Group "helper": S230 (v2.0.1 lane B, B7): one sentence in the `instructions` of `initialize` tells the AI that these tools reach the
// files of the person's phone and not the computer's files, and that they are the way to the phone's files.
//
// Why it works.
// - The sentence is pinned word for word (not a regex that a vaguer sentence would also satisfy), and its place is pinned: second,
//   right after the first sentence, with the rest of the S188 text unchanged after it, so a coder who appends it at the end, who
//   rewrites the first sentence, or who edits the old text fails.
// - The shape rules (one sentence, at most 40 words, appears once, no command or package name, apostrophes as in the rest of the text)
//   are read from the text the helper really answers with, through a real `initialize` of `run` with the fake world, and not only from
//   the exported constant.
// - The words that S193 and S196 forbid are read with the same word lists that the other text tests use (`ai_texts_app_words`,
//   `v191_exact_line`) by running those files, not by copying their lists: they scan AI_INSTRUCTIONS too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { main } from '../../src/cli.mjs';
import { AI_INSTRUCTIONS } from '../../src/texts.mjs';
import { FakeClock } from './support/clock.mjs';
import { FakeTls } from './support/sockets.mjs';
import { makeDeps, plantPairing, LINUX_STORE_ROOT } from './support/misc.mjs';
import { makeRecord } from './support/util.mjs';

const REC = makeRecord('s230');

const FIRST = "Stow lets you work with the files on the user's phone.";
const SENTENCE = "These tools reach the files on the user's phone through Stow, not this computer's files, and when the user speaks of the phone or of files that may be on it, these tools are the way to them.";
const REST = ' Start with list_dir on "/": it lists the folders you may use. Paths start with the storage, for example /internal/Download. A path outside those folders is refused, and the refusal names the allowed folders. search finds files by name, not by what is inside them; to find a fact in a file, read the file. To look at a picture or a PDF page, use view_file. Changing or deleting files can ask the phone\'s owner to confirm; if they decline, say so.';

test('S230 the instructions are the first sentence, the new sentence, and the old text after them, word for word', () => {
  assert.equal(AI_INSTRUCTIONS, `${FIRST} ${SENTENCE}${REST}`);
});

test('S230 the sentence is one sentence of at most 40 words and appears once', () => {
  const words = SENTENCE.split(/\s+/).filter(Boolean);
  assert.ok(words.length <= 40, `${words.length} words`);
  assert.equal((SENTENCE.match(/[.!?]/g) ?? []).length, 1, 'one sentence: one end mark');
  assert.equal(AI_INSTRUCTIONS.split(SENTENCE).length - 1, 1, 'appears once');
  assert.ok(AI_INSTRUCTIONS.indexOf(SENTENCE) === FIRST.length + 1, 'second sentence: right after the first one');
});

test('S230 no exclamation mark, no em dash, no command or package name, still at most 1000 characters (S188, S196)', () => {
  assert.ok(!/[!—]/.test(AI_INSTRUCTIONS));
  assert.ok(!/\bnpx\b|stow-mcp|\bconnect\b|\binstall\b/i.test(AI_INSTRUCTIONS));
  assert.ok(AI_INSTRUCTIONS.length <= 1000, `${AI_INSTRUCTIONS.length} characters`);
});

test('S230 the real initialize answer of `run` carries exactly that text, with no dial, the same for every client', async () => {
  const seen = new Set();
  for (const clientInfo of [{ name: 'claude-code', version: '2.1.0' }, { name: 'Cursor', version: '1' }]) {
    const clock = new FakeClock();
    const w = makeDeps({ clock, tls: new FakeTls({ clock, behavior: { type: 'hang' } }) });
    plantPairing(w.fs, REC, { root: LINUX_STORE_ROOT });
    const done = main(['run'], w.deps);
    w.deps.stdin.push(`${JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo } })}\n`);
    await clock.run(100);
    const answer = w.stdout.json().find((m) => m.id === 0);
    assert.equal(answer.result.instructions, `${FIRST} ${SENTENCE}${REST}`);
    seen.add(answer.result.instructions);
    assert.equal(w.tls.attempts.length, 0, 'no dial');
    w.deps.stdin.end(); await clock.run(31000); await done;
  }
  assert.equal(seen.size, 1);
});
