// Group "helper": lane T3, the new entries of the text table (spec-link S210 to S214), pinned word for word.
// Why it works: the wording is typed here as a literal (a changed texts.mjs cannot move it); kind, ai flag and params are pinned with it, and
// every entry is rendered with its params so that a placeholder that is not declared (or declared and not used) fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TEXTS, text } from '../../src/texts.mjs';

const NEW = {
  'connect.paste_block': { wording: 'Nothing was written. To add Stow to {program}, put this block in the file {file}:\n{block}\nThen quit {program} completely and start it again.', params: ['block', 'file', 'program'] },
  'connect.other_json': { wording: 'The same entry as JSON, for a program that reads a list called mcpServers:\n{block}', params: ['block'] },
  'connect.address_wsl': { wording: 'This computer runs inside WSL, so the address found here belongs to a virtual network that your phone cannot reach. When you start connect again, add --ip and the Wi-Fi address of Windows (this needs mirrored networking in WSL), or start it in a terminal window on the computer itself, outside WSL.', params: [] },
  'connect.address_ssh': { wording: 'You are connected to this computer over ssh, so the address found here may not be on the Wi-Fi of your phone. When you start connect again, add --ip and an address that your phone can reach, or start it in a terminal window on the computer itself.', params: [] },
  'connect.choose_address_one': { wording: 'Only this address was found. Type its number to use it anyway:\n{list}', params: ['list'] },
  'connect.copy_failed': { wording: 'Paired, but the helper could not copy itself to its own folder: {reason}. Your AI program cannot start Stow until it can. Fix that, then run exactly this line in your own terminal window: {cmd} install', params: ['cmd', 'reason'] },
  'cmd.entry_gone': { wording: 'Your AI program starts Stow with a file that is gone: {path}. Repair it by running exactly this line in your own terminal window: {line}', params: ['line', 'path'] },
};

for (const [id, want] of Object.entries(NEW)) {
  test(`S210-S214 ${id}: the wording, kind quoted, a terminal text, exactly these params`, () => {
    assert.ok(Object.hasOwn(TEXTS, id), `${id} is in the table`);
    assert.equal(TEXTS[id].wording, want.wording);
    assert.equal(TEXTS[id].kind, 'quoted');
    assert.equal(TEXTS[id].ai, false);
    assert.deepEqual([...TEXTS[id].params].sort(), want.params);
    const fill = Object.fromEntries(want.params.map((k) => [k, `<${k}>`]));
    assert.equal(text(id, fill), want.wording.replace(/\{([A-Za-z]+)\}/g, (_m, k) => `<${k}>`));
  });
}
