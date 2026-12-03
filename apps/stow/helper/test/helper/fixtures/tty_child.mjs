// Child of real_deps.test.mjs: prints what realDeps() says about the terminals, into the file named by argv[2] (stdout may be a tty,
// a file or a pipe in the case under test, so it cannot carry the answer).
import fs from 'node:fs';
import { realDeps } from '../../../src/real_deps.mjs';

const d = realDeps();
fs.writeFileSync(process.argv[2], JSON.stringify({ isTTY: d.isTTY, stdinTTY: Boolean(process.stdin.isTTY), stdoutTTY: Boolean(process.stdout.isTTY) }));
