// Spec-link S200 (v1.9.2 follow-up; amends the firewall bullet of 4.x, S197 (c)): the firewall hint is said per system.
// Written from the spec before the code: `runConnect` on loopback sockets and a fake clock, with `deps.platform` set to each of the three systems.
// Why it works: the text a person reads must be the one for the computer in front of them (macOS and Linux have no PRIVATE/Public network
// profile, so the Windows sentence is wrong there). The test reads what is really printed, not the table, so a hint that is in the table
// but never chosen by the platform fails here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runConnect } from '../../src/connect.mjs';
import { makeEnv } from './support/connect_env.mjs';

const HINTS = {
  darwin: 'If macOS asks whether node may accept incoming connections, click Allow.',
  win32: 'If a firewall window appears, allow Node on PRIVATE networks only, never Public',
  linux: 'If this computer has a firewall, allow node to receive connections on your home network.',
};
const KEY = 'Phone cannot connect? Press P.';
const QR_CHARS = /[▀▄█]/;
const count = (text, part) => text.split(part).length - 1;

// With platform 'win32' the helper builds Windows paths, and on a POSIX machine a path such as `\\var\\...` is a plain relative name: the store would
// create a folder with backslashes in the working directory. The file works in a scratch folder of its own so that nothing is left in the repository.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'stow-s200-'));
const here = process.cwd();
process.chdir(scratch);
test.after(() => { process.chdir(here); fs.rmSync(scratch, { recursive: true, force: true }); });

for (const platform of ['darwin', 'win32', 'linux']) {
  test(`S200 ${platform}: the firewall hint of this system is printed once, before the first row of the code, and the hints of the other systems are not printed`, { timeout: 60000 }, async () => {
    const env = makeEnv(`s200-${platform}`, { platform, spawn: async () => ({ code: 0, stdout: '', stderr: '' }) });
    const p = runConnect(env.deps, { client: 'other' }).catch((e) => ({ threw: e }));
    try {
      await env.until(() => env.text().includes(KEY), 'the key line');
      const text = env.text();
      assert.equal(count(text, HINTS[platform]), 1, `${platform}: its hint is printed once`);
      assert.ok(text.indexOf(HINTS[platform]) < text.search(QR_CHARS), `${platform}: the hint is before the first row of the code`);
      for (const other of Object.keys(HINTS)) if (other !== platform) assert.equal(count(text, HINTS[other]), 0, `${platform}: the hint of ${other} is not printed`);
    } finally {
      env.sigint();
      await Promise.race([p, new Promise((r) => setTimeout(r, 3000))]);
      env.cleanup();
    }
  });
}
