// Group "helper": checker v1.5, Terminal findings of the review (spec S174, S175, S176, S179).
// node-robust N3 (Ctrl-C at an ask), N5 (F1 = ESC O P), N9 (EPIPE on stdout or stderr).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Terminal } from '../../src/terminal.mjs';
import { StdinQueue, Capture } from './support/misc.mjs';
import { flush } from './support/util.mjs';
import { within } from './support/review.mjs';

function make() {
  const stdin = new StdinQueue();
  stdin.setRawMode = () => stdin;
  const stdout = new Capture({ isTTY: true, columns: 120, rows: 50 });
  const stderr = new Capture({ isTTY: true });
  const term = new Terminal({ stdin, stdout, stderr, isTTY: true });
  return { term, stdin, stdout, stderr };
}

// ---------------------------------------------------------------- S175 Ctrl-C and Ctrl-D at a question (N3)
test('S175 Ctrl-C at a question ends the question with an empty answer (raw mode must not swallow it)', async () => {
  const { term, stdin } = make();
  const answer = term.ask('Remove Pixel, id 0707 0707? [y/N] ');
  await flush();
  stdin.push(Buffer.from([0x03]));
  assert.equal(await within(answer, 1000, 'ask after Ctrl-C'), '');
});

test('S175 Ctrl-C in the middle of a typed answer drops what was typed: the answer is empty, not "y"', async () => {
  const { term, stdin } = make();
  const answer = term.ask('Replace Sim Phone? [y/N] ');
  await flush();
  stdin.push('y');
  await flush();
  stdin.push(Buffer.from([0x03]));
  assert.equal(await within(answer, 1000, 'ask after y then Ctrl-C'), '');
});

test('S175 Ctrl-D at a question ends it with an empty answer', async () => {
  const { term, stdin } = make();
  const answer = term.ask('Which one? ');
  await flush();
  stdin.push(Buffer.from([0x04]));
  assert.equal(await within(answer, 1000, 'ask after Ctrl-D'), '');
});

test('S175 after Ctrl-C the next question is answered at once with an empty answer (the user is leaving, not being asked three times)', async () => {
  const { term, stdin } = make();
  const first = term.ask('One? ');
  await flush();
  stdin.push(Buffer.from([0x03]));
  await within(first, 1000, 'first ask');
  const second = term.ask('Two? ');
  assert.equal(await within(second, 1000, 'second ask'), '');
});

// ---------------------------------------------------------------- S176 function keys (N5)
for (const [name, bytes] of [['F1', '\x1bOP'], ['F2', '\x1bOQ'], ['F3', '\x1bOR'], ['F4', '\x1bOS']]) {
  test(`S176 ${name} (${JSON.stringify(bytes)}) types nothing into a question`, async () => {
    const { term, stdin, stdout } = make();
    const answer = term.ask('Which one? ');
    await flush();
    stdin.push(bytes);
    stdin.push('\r');
    assert.equal(await within(answer, 1000, 'ask'), '', 'the final letter of the sequence is not typed text');
    assert.ok(!/[PQRS]/.test(stdout.text().replace('Which one? ', '')), 'and it is not echoed');
  });
}

test('S176 F1 during the QR wait is not the key p (it would close the pairing listener)', async () => {
  const { term, stdin } = make();
  const it = term.events()[Symbol.asyncIterator]();
  stdin.push('\x1bOP');
  stdin.push(Buffer.from([0x03]));
  const first = await within(it.next(), 1000, 'first event');
  assert.deepEqual(first.value, { type: 'interrupt' }, 'the only event is the Ctrl-C that follows');
});

test('S176 a plain p after F1 still is the key p (the sequence ended)', async () => {
  const { term, stdin } = make();
  const it = term.events()[Symbol.asyncIterator]();
  stdin.push('\x1bOP');
  stdin.push('p');
  const first = await within(it.next(), 1000, 'event');
  assert.deepEqual(first.value, { type: 'key', key: 'p' });
});

// ---------------------------------------------------------------- S179 EPIPE (N9)
class Sink extends EventEmitter {
  constructor() { super(); this.isTTY = false; this.chunks = []; }
  write(chunk) { this.chunks.push(String(chunk)); return true; }
}
const epipe = () => Object.assign(new Error('write EPIPE'), { code: 'EPIPE', syscall: 'write' });

for (const which of ['stdout', 'stderr']) {
  test(`S179 an EPIPE error event on ${which} is not an uncaught error, and later prints do not throw`, () => {
    const streams = { stdout: new Sink(), stderr: new Sink() };
    const term = new Terminal({ stdin: new StdinQueue(), stdout: streams.stdout, stderr: streams.stderr, isTTY: false });
    term.print('a');
    term.printErr('b');
    assert.doesNotThrow(() => streams[which].emit('error', epipe()));
    assert.doesNotThrow(() => { term.print('c'); term.printErr('d'); });
  });
}
