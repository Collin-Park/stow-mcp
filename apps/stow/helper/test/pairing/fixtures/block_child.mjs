// The real helper entry (`main` with the real `realDeps`: the real stdout of the terminal, the real clock) with ONE change: loopback
// is allowed, so that `connect --ip 127.0.0.1` runs on a machine with no firewall prompt. Used by v192_terminal_pty.test.mjs only.
import { main } from '../../../src/cli.mjs';
import { realDeps } from '../../../src/real_deps.mjs';

process.exitCode = await main(process.argv.slice(2), { ...realDeps(), allowLoopback: true });
