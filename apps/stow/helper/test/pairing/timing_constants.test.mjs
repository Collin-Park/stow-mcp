// Group "pairing" (with the helper half of "helper"): the constants of api-link-v1 section 1 and the timer ids of
// section 7.1, locked value by value. Round 3 to 5 changed three of them (P31 dial 3 s, P35 human window 300 s,
// P38 `done` wait 20 s); this file is the lock, so a coder who "fixes" one back (2 s, 120 s, 10 s) fails here.
// The numbers below are typed from the table of api-link-v1 section 1 and the spec, not read from src.
import test from 'node:test';
import assert from 'node:assert/strict';
import { C } from '../../src/constants.mjs';
import { TIMER_IDS } from '../../src/pairing.mjs';

test('P31 dialTimeoutMs is exactly 3000 and a search candidate keeps searchPerCandidateMs 2000', () => {
  assert.equal(C.dialTimeoutMs, 3000);
  assert.equal(C.searchPerCandidateMs, 2000);
});

test('S117 (P31) the dial limit lies between 2.5 s and 3.1 s and above the worst measured ready time of the 7-hour run (2,144 ms)', () => {
  assert.ok(C.dialTimeoutMs > 2500 && C.dialTimeoutMs < 3100);
  assert.ok(C.dialTimeoutMs > 2144);
});

test('P31 "Waking the phone..." (1 s) comes before the dial ends, and the 30 s request clock holds 10 whole dials', () => {
  assert.equal(C.wakingNoticeAfterMs, 1000);
  assert.ok(C.wakingNoticeAfterMs < C.dialTimeoutMs);
  assert.equal(C.requestClockMs, 30000);
  assert.equal(C.requestClockMs / C.dialTimeoutMs, 10);
});

test('S57 the retry schedule is 1, 2, 4, 8, 16, 30 s (milliseconds, no Ms suffix on the name) and is frozen', () => {
  assert.deepEqual([...C.retrySchedule], [1000, 2000, 4000, 8000, 16000, 30000]);
  assert.equal(Object.isFrozen(C.retrySchedule), true);
  assert.equal(Object.hasOwn(C, 'retryScheduleMs'), false);
});

test('P35 the human window is 300000 ms, the secret lives 180000 ms, 3 wrong codes stay the limit', () => {
  assert.equal(C.humanWindowMs, 300000);
  assert.equal(C.listenWindowMs, 180000);
  assert.equal(C.maxWrongCodes, 3);
});

test('P35 the human window is longer than every frame wait, so a slow owner never meets a frame timer first', () => {
  assert.ok(C.humanWindowMs > C.phoneFrameWaitMs);
  assert.ok(C.humanWindowMs > C.revealTimeoutMs);
  assert.ok(C.humanWindowMs > C.pendingWindowMs);
});

test('P38 pendingWindowMs is 20000 and aiModeStartWaitMs is 5000', () => {
  assert.equal(C.pendingWindowMs, 20000);
  assert.equal(C.aiModeStartWaitMs, 5000);
});

test('P38 the done wait holds the old 10 s plus the whole AI-mode start (5 s), and 1 s network + 4 s for steps 1 and 2 + 5 s start', () => {
  assert.ok(C.pendingWindowMs >= 10000 + C.aiModeStartWaitMs);
  assert.ok(C.pendingWindowMs >= 1000 + 4000 + C.aiModeStartWaitMs);
});

test('S62 readyWaitApprovalMs is the prompt timeout plus the link test timeout (70 s) and the handshake window is 60 s', () => {
  assert.equal(C.promptTimeoutMs, 60000);
  assert.equal(C.linkTestTimeoutMs, 10000);
  assert.equal(C.readyWaitApprovalMs, C.promptTimeoutMs + C.linkTestTimeoutMs);
  assert.equal(C.readyWaitApprovalMs, 70000);
  assert.equal(C.handshakeWindowMs, 60000);
  assert.equal(C.approvalNoticeAfterMs, 2000);
});

test('P35 P38 the helper timer ids are human300 and pending20; the old ids human120 and pending10 are gone', () => {
  assert.equal(TIMER_IDS.human, 'human300');
  assert.equal(TIMER_IDS.pending, 'pending20');
  assert.equal(TIMER_IDS.listen, 'listen180');
  assert.equal(TIMER_IDS.offer, 'offer20');
  assert.equal(TIMER_IDS.reverseDial, 'dial20');
  assert.ok(!Object.values(TIMER_IDS).some((v) => /^(human120|pending10)$/.test(v)));
});

// ---------------------------------------------------------------- the rest of the table of section 1, value by value

const TABLE = {
  protocolVersion: 1, v: 1, methodQr: 0x01, methodQrWire: 'qr', alpn: 'stow/1', pairingPort: 49517,
  secretLength: 16, nonceLength: 16, serialLength: 16, fingerprintLength: 32, macLength: 32,
  codeDigits: 6, maxWrongCodes: 3, labelMax: 32, labelEmpty: 'Unnamed', qrPrefix: 'STOW1', qrMinLength: 86, qrMaxLength: 94,
  portMin: 1024, portMax: 65535, listenWindowMs: 180000, humanWindowMs: 300000, pendingWindowMs: 20000, aiModeStartWaitMs: 5000,
  helloTimeoutMs: 5000, tlsHandshakeTimeoutMs: 5000, revealTimeoutMs: 2000, peerPoolMax: 8, peerPerSourceMax: 2, challengedMax: 4,
  preHelloMaxBytes: 4096, reverseOfferMs: 20000, reverseDialTimeoutMs: 20000, phoneDialTimeoutMs: 20000, phoneFrameWaitMs: 10000,
  reversePendingMax: 8, reversePerSourceMax: 2, reverseSocketTimeoutMs: 2000, handshakeWindowMs: 60000, linkTestTimeoutMs: 10000,
  approvalNoticeAfterMs: 2000, readyWaitApprovalMs: 70000, firstFrameTimeoutMs: 10000, pingIdleMs: 20000, silenceLimitMs: 60000,
  maxLine: 44804780, jsonMaxDepth: 32, jsonMaxContainers: 100000, idMax: 128, maxUnauthSockets: 8, reservedForKnown: 2, maxPerSource: 2,
  maxLinksTotal: 8, maxLinksPerPairing: 4, bucketBurst: 60, bucketPerSecond: 20, inFlightPerPairing: 8, inFlightTotal: 16,
  bodyBudget: 96 * 1024 * 1024, promptTimeoutMs: 60000, promptRateLimitMs: 600000, maxNewPromptsPerPairing: 4,
  knownAddressesMax: 8, blockedAddressesMax: 8, byteCapFiles: 500, byteCapBytes: 209715200, dialTimeoutMs: 3000,
  requestClockMs: 30000, routeProbeAddress: '192.0.2.1', wakingNoticeAfterMs: 1000, searchParallel: 64, searchPerCandidateMs: 2000,
  idleLinkCloseMs: 600000, progressMessageMax: 128, helperRequestIdPrefix: 'stow-h-', progressPerSecond: 1, progressMax: 1000,
  reservedToolName: 'stow_status', pairingsDir: 'pairings', removedDir: 'removed', tempMaxAgeMs: 600000, protocolVersionMcp: '2025-11-25',
  odds3Guesses: 3.01e-6,
  refusedEndMs: 5000, // S229 (v2.0.1 lane B, B4): a refused connection ends the call at the latest C.refusedEndMs = 5000 ms after the refusal
};
for (const [name, want] of Object.entries(TABLE)) {
  test(`api section 1: C.${name} is ${JSON.stringify(want)}`, () => assert.equal(C[name], want));
}

test('api section 1: the allowed JSON-RPC error codes of the relay are exactly -32000, -32001, -32600, -32601, -32602, -32603', () => {
  assert.deepEqual([...C.allowedErrorCodes], [-32000, -32001, -32600, -32601, -32602, -32603]);
});

test('api section 1: C holds no name that the table does not list (a stray or renamed constant fails here), and is frozen', () => {
  const known = new Set([...Object.keys(TABLE), 'retrySchedule', 'allowedErrorCodes', 'helperVersion', 'minApp']);
  assert.deepEqual(Object.keys(C).filter((k) => !known.has(k)), []);
  assert.deepEqual([...known].filter((k) => !Object.hasOwn(C, k)), []);
  assert.equal(Object.isFrozen(C), true);
});

test('P23 api section 1: helperVersion and minApp are strict semver strings', () => {
  const strict = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
  assert.match(C.helperVersion, strict);
  assert.match(C.minApp, strict);
});
