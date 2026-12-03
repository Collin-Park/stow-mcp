// Group "helper": lane T3 round C3 (spec-link S212; decisions drafts/v200-t3-computer.md C3; audit gap G05).
// `--client` knows claude-code, cursor, claude-desktop, vscode, windsurf, codex, zed and other. For the five new ones the helper WRITES
// NOTHING: it prints the exact block to paste (JSON or TOML in that program's own format, escaped for the platform), the file where it goes on
// this system, and that the program must be started again. `other` prints the shell line and a JSON block. `connect`'s question lists all eight.
//
// Why it works: every golden is built by an independent generator in this file (JSON.stringify for JSON, a three-line escape function for
// TOML) from the same inputs as the run, for each client on each of linux, darwin and win32 (a Windows path with a space and a non-ASCII
// letter), and the printed JSON is parsed back and read with the schema that the program documents; the TOML is pinned by its exact form.
// A run that prints a block for another program's schema, a path with a lone backslash, or writes a file, fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as config from '../../src/config.mjs';
import { parseArgs, main } from '../../src/cli.mjs';
import { chooseClient } from '../../src/install.mjs';
import { Terminal } from '../../src/terminal.mjs';
import { TEXTS } from '../../src/texts.mjs';
import { FakeFs } from './support/fs.mjs';
import { makeDeps, plantPairing, INSTALL_LINES } from './support/misc.mjs';
import { makeRecord, flush } from './support/util.mjs';

const REC = makeRecord('v200-c3');
const ID = REC.id;
const NEW_CLIENTS = ['claude-desktop', 'vscode', 'windsurf', 'codex', 'zed'];
const ALL_CLIENTS = ['claude-code', 'cursor', ...NEW_CLIENTS, 'other'];
const PROGRAM = { 'claude-desktop': 'Claude Desktop', vscode: 'VS Code', windsurf: 'Windsurf', codex: 'Codex', zed: 'Zed' };

// ---- the three computers of the matrix
const PLATFORMS = {
  linux: { platform: 'linux', homedir: '/home/u', env: {}, uid: 1000, execPath: '/usr/local/bin/node', store: '/home/u/.local/state/stow-mcp', sep: '/' },
  darwin: { platform: 'darwin', homedir: '/Users/u', env: {}, uid: 501, execPath: '/usr/local/bin/node', store: '/Users/u/Library/Application Support/stow-mcp', sep: '/' },
  win32: { platform: 'win32', homedir: 'C:\\Users\\Zoë', env: { LOCALAPPDATA: 'C:\\Users\\Zoë\\AppData\\Local', APPDATA: 'C:\\Users\\Zoë\\AppData\\Roaming' }, uid: null, execPath: 'C:\\Program Files\\nodejs\\node.exe', store: 'C:\\Users\\Zoë\\AppData\\Local\\stow-mcp', sep: '\\' },
};
const binOf = (P) => [P.store, 'app', '0.1.0', 'bin', 'stow-mcp.mjs'].join(P.sep);
const argsOf = (P) => [binOf(P), 'run', '--pairing', ID];

/** Where each program keeps its file on each system (the decision): the text that the helper must print after "the file". */
function fileOf(client, P) {
  const j = (...parts) => parts.join(P.sep);
  const appdata = P.env.APPDATA ?? j(P.homedir, 'AppData', 'Roaming');
  switch (client) {
    case 'claude-desktop': return P.platform === 'darwin' ? j(P.homedir, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json') : P.platform === 'win32' ? j(appdata, 'Claude', 'claude_desktop_config.json') : j(P.homedir, '.config', 'Claude', 'claude_desktop_config.json');
    case 'vscode': return P.platform === 'darwin' ? j(P.homedir, 'Library', 'Application Support', 'Code', 'User', 'mcp.json') : P.platform === 'win32' ? j(appdata, 'Code', 'User', 'mcp.json') : j(P.homedir, '.config', 'Code', 'User', 'mcp.json');
    case 'windsurf': return j(P.homedir, '.codeium', 'windsurf', 'mcp_config.json');
    case 'codex': return j(P.homedir, '.codex', 'config.toml');
    case 'zed': return P.platform === 'win32' ? j(appdata, 'Zed', 'settings.json') : j(P.homedir, '.config', 'zed', 'settings.json');
    default: throw new Error(client);
  }
}

// ---- the independent generators
const J = (o) => JSON.stringify(o, null, 2);
const tomlString = (s) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
function blockOf(client, P) {
  const command = P.execPath;
  const args = argsOf(P);
  switch (client) {
    case 'claude-desktop': return J({ mcpServers: { stow: { command, args } } });
    case 'vscode': return J({ servers: { stow: { type: 'stdio', command, args } } });
    case 'windsurf': return J({ mcpServers: { stow: { command, args } } });
    case 'zed': return J({ context_servers: { stow: { source: 'custom', command, args } } });
    case 'codex': return `[mcp_servers.stow]\ncommand = ${tomlString(command)}\nargs = [${args.map(tomlString).join(', ')}]`;
    default: throw new Error(client);
  }
}
const pasteText = (client, P) => `Nothing was written. To add Stow to ${PROGRAM[client]}, put this block in the file ${fileOf(client, P)}:\n${blockOf(client, P)}\nThen quit ${PROGRAM[client]} completely and start it again.`;
const otherJson = (P) => J({ mcpServers: { stow: { command: P.execPath, args: argsOf(P) } } });
const OTHER_JSON_INTRO = 'The same entry as JSON, for a program that reads a list called mcpServers:';

/** A computer that has one pairing and the package to copy; `install --client X` is the path that prints the block (connect prints the same through offerClientConfig). */
function clientWorld(P) {
  const w = makeDeps({ fs: new FakeFs({ uid: P.uid ?? 1000 }), deps: { platform: P.platform, homedir: P.homedir, env: P.env, uid: P.uid, execPath: P.execPath, scriptPath: '/pkg/bin/stow-mcp.mjs', installLines: INSTALL_LINES } });
  for (const [p, c] of Object.entries({ '/pkg/package.json': JSON.stringify({ name: 'stow-mcp', version: '0.1.0', files: ['bin', 'src', 'install-lines.json'] }), '/pkg/bin/stow-mcp.mjs': 'x\n', '/pkg/src/cli.mjs': 'y\n', '/pkg/install-lines.json': JSON.stringify(INSTALL_LINES) })) w.fs.put(p, c, { mode: 0o644, dirMode: 0o755 });
  plantPairing(w.fs, REC, { root: P.store });
  w.fs.ops.length = 0;
  return w;
}
const configFilesWritten = (w) => w.fs.ops.filter((o) => ['open', 'rename', 'mkdir', 'writeFile'].includes(o.op) && !o.path?.includes('stow-mcp') && !o.path?.startsWith('/pkg')).map((o) => `${o.op} ${o.path}`);

// ================================================================ the command line

test('S212 --client takes exactly the eight names; another word is a usage error', () => {
  for (const c of ALL_CLIENTS) {
    assert.equal(parseArgs(['connect', '--client', c]).flags.client, c);
    assert.equal(parseArgs(['install', '--client', c]).flags.client, c);
  }
  for (const bad of ['vim', 'Codex', 'claude', 'claude_desktop', 'vs-code', '']) {
    assert.throws(() => parseArgs(['connect', '--client', bad]), (e) => e.code === 'usage', bad);
  }
});

// ================================================================ the golden blocks, per client and per platform

for (const [name, P] of Object.entries(PLATFORMS)) {
  for (const client of NEW_CLIENTS) {
    test(`S212 install --client ${client} on ${name}: prints exactly the block, the file and the restart line, and writes nothing`, async () => {
      const w = clientWorld(P);
      assert.equal(await main(['install', '--client', client], w.deps), 0);
      const printed = w.stdout.text();
      assert.ok(printed.endsWith(`${pasteText(client, P)}\n`), printed);
      assert.ok(!printed.includes('[y/N]'), 'a block that is only printed asks no question');
      assert.deepEqual(w.spawn.calls, [], 'no program is started');
      assert.deepEqual(configFilesWritten(w), [], 'the helper writes nothing outside its own folder');
      assert.equal(w.fs.exists(fileOf(client, P)), false, 'the file of the program is not created');
    });
  }
}

test('S212 the printed JSON is read back with the schema that each program documents (linux, a path with a space and one with a non-ASCII letter)', async () => {
  for (const [name, P] of Object.entries(PLATFORMS)) {
    for (const client of ['claude-desktop', 'vscode', 'windsurf', 'zed']) {
      const w = clientWorld(P);
      await main(['install', '--client', client], w.deps);
      const printed = w.stdout.text();
      const json = printed.slice(printed.indexOf(':\n{') + 2, printed.indexOf('\nThen quit'));
      const doc = JSON.parse(json);
      const entry = { 'claude-desktop': doc.mcpServers, vscode: doc.servers, windsurf: doc.mcpServers, zed: doc.context_servers }[client]?.stow;
      assert.ok(entry, `${name} ${client}: the entry stow is where the program reads it`);
      assert.equal(entry.command, P.execPath, `${name} ${client}`);
      assert.deepEqual(entry.args, argsOf(P), `${name} ${client}: the args survive the escaping`);
      if (client === 'vscode') assert.equal(entry.type, 'stdio', 'VS Code needs the type');
      if (client === 'zed') assert.equal(entry.source, 'custom');
      assert.deepEqual(Object.keys(doc), [{ 'claude-desktop': 'mcpServers', vscode: 'servers', windsurf: 'mcpServers', zed: 'context_servers' }[client]], 'nothing else is in the block');
    }
  }
});

test('S212 Codex: the TOML has exactly the form [mcp_servers.stow] / command / args, a Windows path with every backslash doubled', async () => {
  const w = clientWorld(PLATFORMS.win32);
  await main(['install', '--client', 'codex'], w.deps);
  assert.ok(w.stdout.text().includes([
    '[mcp_servers.stow]',
    'command = "C:\\\\Program Files\\\\nodejs\\\\node.exe"',
    `args = ["C:\\\\Users\\\\Zoë\\\\AppData\\\\Local\\\\stow-mcp\\\\app\\\\0.1.0\\\\bin\\\\stow-mcp.mjs", "run", "--pairing", "${ID}"]`,
  ].join('\n')), w.stdout.text());
  const l = clientWorld(PLATFORMS.linux);
  await main(['install', '--client', 'codex'], l.deps);
  assert.ok(l.stdout.text().includes(`[mcp_servers.stow]\ncommand = "/usr/local/bin/node"\nargs = ["/home/u/.local/state/stow-mcp/app/0.1.0/bin/stow-mcp.mjs", "run", "--pairing", "${ID}"]`), l.stdout.text());
});

test('S212 the file of each program: APPDATA when set, else <home>\\AppData\\Roaming on Windows', async () => {
  const P = { ...PLATFORMS.win32, env: { LOCALAPPDATA: PLATFORMS.win32.env.LOCALAPPDATA } };
  const w = clientWorld(P);
  await main(['install', '--client', 'vscode'], w.deps);
  assert.ok(w.stdout.text().includes('put this block in the file C:\\Users\\Zoë\\AppData\\Roaming\\Code\\User\\mcp.json:\n'), w.stdout.text());
});

test('S212 the table holds the two new texts word for word', () => {
  assert.equal(TEXTS['connect.paste_block'].wording, 'Nothing was written. To add Stow to {program}, put this block in the file {file}:\n{block}\nThen quit {program} completely and start it again.');
  assert.deepEqual([...TEXTS['connect.paste_block'].params].sort(), ['block', 'file', 'program']);
  assert.equal(TEXTS['connect.paste_block'].kind, 'quoted');
  assert.equal(TEXTS['connect.paste_block'].ai, false);
  assert.equal(TEXTS['connect.other_json'].wording, `${OTHER_JSON_INTRO}\n{block}`);
  assert.deepEqual([...TEXTS['connect.other_json'].params], ['block']);
  assert.equal(TEXTS['connect.other_json'].ai, false);
});

test('S212 offerClientConfig for `other` prints the shell line of connect.config_show and then the JSON block (exact)', async () => {
  const { offerClientConfig } = await import('../../src/install.mjs');
  for (const [name, P] of Object.entries(PLATFORMS)) {
    const w = clientWorld(P);
    const term = new Terminal(w.deps);
    await offerClientConfig(w.deps, term, { client: 'other', binPath: binOf(P), pairingId: ID });
    term.close();
    const printed = w.stdout.text();
    const line = printed.split('\n')[1];
    assert.equal(printed, `Add this MCP server to your AI client:\n${line}\n${OTHER_JSON_INTRO}\n${otherJson(P)}\n`, name);
    assert.ok(line.includes(argsOf(P)[0].replace(/'/g, "'\\''")) || line.includes(argsOf(P)[0]), `${name}: the shell line holds the script`);
    assert.deepEqual(JSON.parse(otherJson(P)).mcpServers.stow.args, argsOf(P));
  }
});

// ================================================================ connect's question

const LIST = '1) Claude Code\n2) Cursor\n3) Claude Desktop\n4) VS Code\n5) Windsurf\n6) Codex\n7) Zed\n8) Another program';
async function ask({ answer, claude = false, cursor = false, wanted }) {
  const w = makeDeps({ deps: { env: { PATH: '/usr/local/bin' } } });
  if (claude) w.fs.put('/usr/local/bin/claude', 'x', { mode: 0o755, dirMode: 0o755 });
  if (cursor) w.fs.mkdirp('/home/u/.cursor');
  if (answer !== undefined) w.deps.stdin.push(answer);
  const term = new Terminal(w.deps);
  const got = await Promise.race([chooseClient(w.deps, term, wanted), flush(40).then(() => 'STUCK')]);
  term.close();
  return { got, printed: w.stdout.text() };
}

test('S212 connect asks "Which AI client do you use?" with all eight programs in this order when it is not sure of exactly one', async () => {
  for (const [label, o] of [['nothing found', {}], ['both found', { claude: true, cursor: true }]]) {
    const r = await ask({ ...o, answer: '6\n' });
    assert.equal(r.printed, `Which AI client do you use? Type the number:\n${LIST}\n> `, label);
    assert.equal(r.got, 'codex', label);
  }
});

test('S212 every number picks its program; a word, 0 and 9 pick `other`', async () => {
  const want = ['claude-code', 'cursor', 'claude-desktop', 'vscode', 'windsurf', 'codex', 'zed', 'other'];
  for (let i = 0; i < want.length; i++) assert.equal((await ask({ answer: `${i + 1}\n` })).got, want[i], String(i + 1));
  for (const bad of ['0\n', '9\n', 'zed\n', '\n']) assert.equal((await ask({ answer: bad })).got, 'other', JSON.stringify(bad));
});

test('S212 exactly one program found: no question (Claude Code or Cursor); --client given: no question', async () => {
  assert.deepEqual(await ask({ claude: true }), { got: 'claude-code', printed: '' });
  assert.deepEqual(await ask({ cursor: true }), { got: 'cursor', printed: '' });
  assert.deepEqual(await ask({ wanted: 'zed' }), { got: 'zed', printed: '' });
});
