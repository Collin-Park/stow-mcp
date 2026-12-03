// @ts-check
// Fixed strings of the helper (api-link-v1 section 6.7, spec 3.7, S146). Every printed string comes from this table.
// `kind`: "quoted" = the spec gives the wording (a test pins the exact string); "snapshot" = a first draft whose
// PROPERTIES are pinned (AI texts start "Tell the user:" and end "Do not retry.", except `ai.rate_limited` (P22), which is quoted, and `ai.reachable` (P46, S189), the success text that says what to call next; no peer text; no bare command name).
// `ai: true` = the text goes to the AI client. Placeholders are `{param}`; `<cmd>` forms are given as the param `cmd`.

import { StowError } from './errors.mjs';

/** @typedef {{ wording: string, params: readonly string[], kind: "quoted" | "snapshot", ai: boolean }} TextEntry */

/** @type {Readonly<Record<string, TextEntry>>} */
export const TEXTS = Object.freeze({
  "connect.not_terminal": { wording: "Run this in your own terminal window, not through your AI, because it shows a code only you should see. Run exactly this line there: npx {package} connect", params: ["package"], kind: "quoted", ai: false },
  "install.not_terminal": { wording: "Run this in your own terminal window, not through your AI. Run exactly this line there: npx {package} install", params: ["package"], kind: "quoted", ai: false },
  "env.risky_node_options": { wording: "Refusing to start: NODE_OPTIONS contains {flag}, which could change what this program runs. Unset NODE_OPTIONS and try again.", params: ["flag"], kind: "snapshot", ai: false },
  "env.node_too_old": { wording: "This program needs Node {need} or newer. You have Node {have}. Update Node and try again.", params: ["have", "need"], kind: "snapshot", ai: false },
  "connect.choose_address": { wording: "More than one network address was found. Type the number of the Wi-Fi address your phone uses:\n{list}", params: ["list"], kind: "snapshot", ai: false },
  "connect.address_refused": { wording: "That address cannot be used: {reason}. Use a private Wi-Fi address on the same network as your phone.", params: ["reason"], kind: "snapshot", ai: false },
  "connect.using_wifi": { wording: "Using Wi-Fi {ip} port {port}", params: ["ip", "port"], kind: "quoted", ai: false },
  "connect.firewall_hint": { wording: "If a firewall window appears, allow Node on PRIVATE networks only, never Public", params: [], kind: "quoted", ai: false },
  "connect.firewall_hint_darwin": { wording: "If macOS asks whether node may accept incoming connections, click Allow.", params: [], kind: "quoted", ai: false },
  "connect.firewall_hint_linux": { wording: "If this computer has a firewall, allow node to receive connections on your home network.", params: [], kind: "quoted", ai: false },
  "connect.countdown": { wording: "Scan within {seconds} seconds.", params: ["seconds"], kind: "snapshot", ai: false },
  "connect.offer_reverse": { wording: "Phone cannot connect? Press P.", params: [], kind: "quoted", ai: false },
  "connect.window_too_small": { wording: "Make this window larger: at least {needColumns} columns by {needRows} rows. The code then appears by itself.", params: ["needRows", "needColumns"], kind: "quoted", ai: false },
  "connect.phone_prompt": { wording: "Phone: {name}, id {shortId}. Type the 6 digits shown on THAT phone (never into your AI chat):", params: ["name", "shortId"], kind: "quoted", ai: false },
  "connect.code_wrong": { wording: "That code is wrong. {left} tries left.", params: ["left"], kind: "snapshot", ai: false },
  "connect.code_malformed": { wording: "Type the 6 digits shown on the phone.", params: [], kind: "snapshot", ai: false },
  "connect.code_repeat": { wording: "You already tried that code.", params: [], kind: "snapshot", ai: false },
  "connect.reverse_ask_address": { wording: "Type the phone's address and port as shown on the phone (for example 192.168.1.20:49517):", params: [], kind: "snapshot", ai: false },
  "connect.reverse_dialing": { wording: "Connecting to the phone...", params: [], kind: "snapshot", ai: false },
  "connect.reverse_failed": { wording: "Could not connect to the phone. Press P to try again.", params: [], kind: "snapshot", ai: false },
  "connect.failed_timeout": { wording: "Pairing timed out. Run the command again.", params: [], kind: "snapshot", ai: false },
  "connect.failed_cancelled": { wording: "Pairing cancelled. Nothing was saved on this computer. Run the command again to pair.", params: [], kind: "quoted", ai: false },
  "connect.failed_codes": { wording: "Too many wrong codes. Pairing stopped. Run the command again.", params: [], kind: "snapshot", ai: false },
  "connect.failed_protocol": { wording: "The phone and this computer could not agree. Pairing stopped. Update Stow on the phone and try again.", params: [], kind: "snapshot", ai: false },
  "connect.failed_store": { wording: "Could not save the pairing on this computer. Nothing was changed on the phone side that you need to undo; remove this computer in Stow > Computers and try again.", params: [], kind: "snapshot", ai: false },
  "connect.failed_phone_closed": { wording: "The phone closed the connection. Pairing stopped and nothing was saved. Run the command again and scan the new code.", params: [], kind: "quoted", ai: false },
  "connect.replace_ask": { wording: "Replace {label} (last used {lastUsed})? [y/N]", params: ["label", "lastUsed"], kind: "quoted", ai: false },
  "connect.leftover_deleted": { wording: "Removed an unfinished pairing file left from an earlier run.", params: [], kind: "snapshot", ai: false },
  "connect.testing_link": { wording: "Testing the link...", params: [], kind: "snapshot", ai: false },
  "connect.paired_tested": { wording: "Paired with {name}. The link works.", params: ["name"], kind: "quoted", ai: false },
  "connect.paired_untested": { wording: "Paired, not tested. Run {cmd} doctor after fixing the causes below.", params: ["cmd"], kind: "quoted", ai: false },
  "connect.causes": { wording: "Possible causes: same Wi-Fi? guest Wi-Fi or client isolation? VPN? local-network permission? AI mode on?", params: [], kind: "snapshot", ai: false },
  "connect.next_step": { wording: "Restart your AI client, then ask: what is on my phone?", params: [], kind: "quoted", ai: false },
  "connect.choose_client": { wording: "Which AI client do you use? Type the number:\n{list}", params: ["list"], kind: "snapshot", ai: false },
  "connect.config_show": { wording: "Add this MCP server to your AI client:\n{text}", params: ["text"], kind: "snapshot", ai: false },
  "connect.config_done": { wording: "Written. Restart your AI client to use it.", params: [], kind: "snapshot", ai: false },
  "connect.config_declined": { wording: "Nothing was written, so your AI client is not set up yet. Add this when you are ready:\n{text}", params: ["text"], kind: "snapshot", ai: false },
  "connect.config_failed": { wording: "Could not write it. Add the server yourself with the line above.", params: [], kind: "snapshot", ai: false },
  "connect.config_ask": { wording: "Write this? [y/N]\n{text}", params: ["text"], kind: "quoted", ai: false },
  "connect.paste_block": { wording: "Nothing was written. To add Stow to {program}, put this block in the file {file}:\n{block}\nThen quit {program} completely and start it again.", params: ["program", "file", "block"], kind: "quoted", ai: false },
  "connect.other_json": { wording: "The same entry as JSON, for a program that reads a list called mcpServers:\n{block}", params: ["block"], kind: "quoted", ai: false },
  "connect.address_wsl": { wording: "This computer runs inside WSL, so the address found here belongs to a virtual network that your phone cannot reach. When you start connect again, add --ip and the Wi-Fi address of Windows (this needs mirrored networking in WSL), or start it in a terminal window on the computer itself, outside WSL.", params: [], kind: "quoted", ai: false },
  "connect.address_ssh": { wording: "You are connected to this computer over ssh, so the address found here may not be on the Wi-Fi of your phone. When you start connect again, add --ip and an address that your phone can reach, or start it in a terminal window on the computer itself.", params: [], kind: "quoted", ai: false },
  "connect.choose_address_one": { wording: "Only this address was found. Type its number to use it anyway:\n{list}", params: ["list"], kind: "quoted", ai: false },
  "connect.copy_failed": { wording: "Paired, but the helper could not copy itself to its own folder: {reason}. Your AI program cannot start Stow until it can. Fix that, then run exactly this line in your own terminal window: {cmd} install", params: ["reason", "cmd"], kind: "quoted", ai: false },
  "cmd.entry_gone": { wording: "Your AI program starts Stow with a file that is gone: {path}. Repair it by running exactly this line in your own terminal window: {line}", params: ["path", "line"], kind: "quoted", ai: false },
  "run.waking": { wording: "Waking the phone...", params: [], kind: "quoted", ai: false },
  "run.searching": { wording: "Looking for the phone on {cidr}...", params: ["cidr"], kind: "quoted", ai: false },
  "run.not_found": { wording: "The phone was not found. Open Stow and look at AI mode: if this computer is not in the list, connect it again with: {cmd} connect; if AI mode is off, turn it on. Then run: {cmd} doctor", params: ["cmd"], kind: "quoted", ai: false },
  "run.waiting_approval": { wording: "Waiting for approval on the phone...", params: [], kind: "quoted", ai: false },
  "run.handshake_failed": { wording: "Could not make a secure link to the phone. Common causes: Stow on the phone was reset, the phone was replaced, or you removed this computer there. If none of these is true, someone on your network may be pretending to be your phone. Do not use this link. Run {cmd} doctor.", params: ["cmd"], kind: "snapshot", ai: false },
  "run.removed": { wording: "This phone removed this computer. Run {cmd} connect to pair again.", params: ["cmd"], kind: "quoted", ai: false },
  "run.helper_too_old": { wording: "This helper (version {version}) is too old for Stow on your phone. Update it with the install lines shown in Stow.", params: ["version"], kind: "snapshot", ai: false },
  "ai.phone_unreachable": { wording: "Tell the user: the phone could not be reached. Open Stow on the phone: it shows if AI mode is on, paused or off and what to do. The phone and this computer must be on the same Wi-Fi. If the Wi-Fi or the router changed, run exactly this line in your own terminal window: npx {package} doctor. Do not retry.", params: ["package"], kind: "quoted", ai: true },
  "ai.ai_mode_off": { wording: "Tell the user: AI mode is off in Stow. Open Stow and turn AI mode on. Do not retry.", params: [], kind: "snapshot", ai: true },
  "ai.phone_removed": { wording: "Tell the user: the phone removed this computer. To pair again, run exactly this line in your own terminal window: npx {package} connect. Do not run it for the user. Do not retry.", params: ["package"], kind: "quoted", ai: true },
  "ai.view_only": { wording: "Tell the user: Stow is set to Can view. To allow changes, open Stow > Computers, choose this computer and change Access. Do not retry.", params: [], kind: "snapshot", ai: true },
  "ai.too_many_windows": { wording: "Tell the user: Stow is open in too many AI windows. Close one and ask again. Do not retry.", params: [], kind: "snapshot", ai: true },
  "ai.link_refused": { wording: "Tell the user: the secure link to the phone failed. The usual cause is that Stow on the phone was reset, its data was cleared or it was installed again, so it no longer knows this computer. Open Stow on the phone and look at Stow > Computers: if this computer is not in the list, pair again with exactly this line in your own terminal window: npx {package} connect. If it is in the list and nothing was reset, do not use this link. Do not retry.", params: ["package"], kind: "quoted", ai: true },
  "ai.update_helper": { wording: "Tell the user: the Stow connector on this computer and Stow on the phone do not match. In Stow, open AI mode and choose this computer: it shows the exact lines. Run only those lines in your own terminal window. Do not run another package. Do not retry.", params: [], kind: "quoted", ai: true },
  "ai.waiting_approval": { wording: "Tell the user: waiting for approval on the phone. Do not retry.", params: [], kind: "snapshot", ai: true },
  "ai.not_approved": { wording: "Tell the user: the phone did not approve this connection. In Stow, open AI mode, choose this computer and tap Let it connect now, then ask again. Do not retry.", params: [], kind: "snapshot", ai: true },
  "ai.byte_cap": { wording: "Tell the user: Stow stopped reading because the read limit was reached. To let it read more, open Stow, open this computer in AI mode and tap Allow more. Do not retry.", params: [], kind: "snapshot", ai: true },
  "ai.rate_limited": { wording: "Tell the user: Stow is busy. Wait 10 seconds, then try once more.", params: [], kind: "quoted", ai: true },
  "ai.too_large": { wording: "Tell the user: that request or answer is too large for Stow. Do not retry.", params: [], kind: "snapshot", ai: true },
  "ai.generic": { wording: "Tell the user: Stow could not do that. Do not retry.", params: [], kind: "snapshot", ai: true },
  "ai.unknown_tool": { wording: "Tell the user: Stow has no tool with this name. Do not retry.", params: [], kind: "snapshot", ai: true },
  "ai.update_phone": { wording: "Tell the user: update Stow on the phone. Do not retry.", params: [], kind: "quoted", ai: true },
  "ai.status_causes": { wording: "Tell the user: the phone could not be reached. Open Stow on the phone: it shows if AI mode is on, paused or off and what to do. The phone and this computer must be on the same Wi-Fi, without guest Wi-Fi, client isolation or a VPN, and this computer needs the local-network permission. If the Wi-Fi or the router changed, run exactly this line in your own terminal window: npx {package} doctor. Do not retry.", params: ["package"], kind: "quoted", ai: true },
  "ai.link_lost": { wording: "Tell the user: Phone link lost. Open Stow and look at AI mode: if it is off, turn it on; if this computer is not in the list, connect it again with exactly this line in your own terminal window: npx {package} connect. Do not run it for the user. Do not retry.", params: ["package"], kind: "quoted", ai: true },
  "ai.reachable": { wording: "Stow is reachable. Next, call list_dir with \"/\" to see the folders you may use.", params: [], kind: "quoted", ai: true },
  "cmd.list_header": { wording: "Paired phones:", params: [], kind: "snapshot", ai: false },
  "cmd.remove_done": { wording: "Removed this phone from this computer.", params: [], kind: "snapshot", ai: false },
  "cmd.remove_done_named": { wording: "That was {label}, id {shortId}.", params: ["label", "shortId"], kind: "snapshot", ai: false },
  "cmd.remove_also_phone": { wording: "The phone was not told, so it still lists this computer. When the phone is on, open Stow > Computers, choose this computer and remove it there.", params: [], kind: "quoted", ai: false },
  "cmd.remove_confirm": { wording: "Remove {label}, id {shortId}? [y/N]", params: ["label", "shortId"], kind: "quoted", ai: false },
  "cmd.remove_cancelled": { wording: "Nothing was removed.", params: [], kind: "snapshot", ai: false },
  "cmd.remove_unknown": { wording: "No pairing matches that id. Run {cmd} list to see them.", params: ["cmd"], kind: "snapshot", ai: false },
  "cmd.set_address_done": { wording: "Saved the new phone address.", params: [], kind: "snapshot", ai: false },
  "cmd.uninstall_done": { wording: "Removed the Stow helper files and pairings from this computer.", params: [], kind: "snapshot", ai: false },
  "cmd.firewall_removal": { wording: "If you allowed Node in your firewall for Stow, you can remove that rule in your firewall settings.", params: [], kind: "snapshot", ai: false },
  "cmd.doctor_ok": { wording: "The link to the phone works.", params: [], kind: "snapshot", ai: false },
  "cmd.doctor_mcpjson_warning": { wording: "A project .mcp.json in this folder has an entry named stow. It may start something other than this helper. Check it.", params: [], kind: "snapshot", ai: false },
  "cmd.version_unknown": { wording: "Version unknown.", params: [], kind: "snapshot", ai: false },
  "cmd.list_empty": { wording: "No phone is paired with this computer.", params: [], kind: "snapshot", ai: false },
  "cmd.no_pairings": { wording: "No phone is paired with this computer. Run {cmd} connect first.", params: ["cmd"], kind: "snapshot", ai: false },
  "cmd.need_pairing": { wording: "More than one phone is paired. Run the command again with --pairing and one of these ids:\n{ids}", params: ["ids"], kind: "snapshot", ai: false },
  "cmd.remove_ambiguous": { wording: "More than one pairing has that short id. Use the long id that {cmd} list shows.", params: ["cmd"], kind: "snapshot", ai: false },
  "cmd.set_address_refused": { wording: "That address cannot be used: {reason}. Use the private Wi-Fi address and port that Stow shows on the phone.", params: ["reason"], kind: "snapshot", ai: false },
  "cmd.doctor_not_found": { wording: "The phone was not found on this network. Open Stow and look at AI mode: if this computer is not in the list, connect it again with: {cmd} connect; if AI mode is off, turn it on. Then check that the phone is on the same Wi-Fi. If Stow shows a different address and port, save them with: {cmd} set-address <ip>:<port>", params: ["cmd"], kind: "snapshot", ai: false },
  "cmd.doctor_waiting_tap": { wording: "The phone answered and is waiting for you: open Stow on the phone and tap Allow, then run {cmd} doctor again.", params: ["cmd"], kind: "snapshot", ai: false },
  "cmd.uninstall_config_left": { wording: "Not changed, and still pointing at Stow (remove it yourself when you want):\n{text}", params: ["text"], kind: "snapshot", ai: false },
  "cmd.uninstall_backup": { wording: "A copy of the old config is left at {path}.", params: ["path"], kind: "snapshot", ai: false },
  "cmd.install_command": { wording: "Your AI client runs the helper with: {cmd}", params: ["cmd"], kind: "snapshot", ai: false },
  "cmd.set_address_bad": { wording: "Type the address as <ip>:<port>, for example 192.168.1.20:49517.", params: [], kind: "snapshot", ai: false },
  "cmd.uninstall_config_ask": { wording: "Remove the Stow entry from your AI client config? [y/N]\n{text}", params: ["text"], kind: "snapshot", ai: false },
  "cmd.uninstall_config_done": { wording: "Removed the Stow entry from your AI client config.", params: [], kind: "snapshot", ai: false },
  "cmd.install_done": { wording: "Installed the Stow helper {version} in its own folder.", params: ["version"], kind: "snapshot", ai: false },
  "store.refused": { wording: "The Stow store cannot be used: {reason}.", params: ["reason"], kind: "snapshot", ai: false },
  "env.run_location": { wording: "This copy is not at its private install location. Run exactly this line, then use the command it prints: npx {package} install", params: ["package"], kind: "quoted", ai: false },
  "store.root_mismatch": { wording: "Two Stow stores were found: {rootA} and {rootB}. Remove the one you do not use, then try again.", params: ["rootA", "rootB"], kind: "snapshot", ai: false },
  "usage.text": { wording: "Usage: run the command with one of: connect, install, run, list, remove, set-address, doctor, uninstall, version, help.", params: [], kind: "snapshot", ai: false },
});

/** Every text id. @type {readonly string[]} */
/**
 * The static `instructions` of the `initialize` answer (spec-link P46, S188): the same for every client and every call, no peer text,
 * no version, at most 1000 characters.
 */
export const AI_INSTRUCTIONS = 'Stow lets you work with the files on the user\'s phone. These tools reach the files on the user\'s phone through Stow, not this computer\'s files, and when the user speaks of the phone or of files that may be on it, these tools are the way to them. Start with list_dir on "/": it lists the folders you may use. Paths start with the storage, for example /internal/Download. A path outside those folders is refused, and the refusal names the allowed folders. search finds files by name, not by what is inside them; to find a fact in a file, read the file. To look at a picture or a PDF page, use view_file. Changing or deleting files can ask the phone\'s owner to confirm; if they decline, say so.';

export const TEXT_IDS = Object.freeze(Object.keys(TEXTS));

/** Wire `data.reason` of a phone error -> text id (`RelayFilter.fromPhone` applies it; anything else maps to `ai.generic`). */
export const REASON_TEXT = Object.freeze({
  rate_limited: 'ai.rate_limited',
  too_large: 'ai.too_large',
  byte_cap: 'ai.byte_cap',
  view_only: 'ai.view_only',
  unknown_tool: 'ai.update_phone',
});

/** `bye` reason -> text id of the AI text (spec 3.7). */
export const BYE_TEXT = Object.freeze({
  not_approved: 'ai.not_approved',
  removed: 'ai.phone_removed',
  shutdown: 'ai.ai_mode_off',
  busy: 'ai.too_many_windows',
  version: 'ai.update_helper',
  helper_too_old: 'ai.update_helper',
});

/** `StowError.code` of a failed link -> text id of the AI text (spec 3.7); `dial_closed` uses `byeReason` first (BYE_TEXT). */
export const DIAL_ERROR_TEXT = Object.freeze({
  dial_pin: 'ai.link_refused',
  dial_tls: 'ai.link_refused',
  dial_no_ready: 'ai.waiting_approval',
  dial_refused: 'ai.phone_unreachable',
  dial_unreachable: 'ai.phone_unreachable',
  dial_timeout: 'ai.phone_unreachable',
  dial_closed: 'ai.link_lost',
  link_protocol: 'ai.generic',
});

const PLACEHOLDER = /\{([A-Za-z]+)\}/g;

/**
 * Throws StowError('unknown_text') for an id not in the table and StowError('text_param') for a missing param.
 * Params are sanitized strings or numbers only. `cmd` = the quoted `deps.execPath`, a space, and the quoted `deps.scriptPath` (spec 3.7).
 * Each placeholder is filled in one pass with the value as it is: no `$` pattern and no second pass over inserted text.
 * @param {string} id
 * @param {Record<string, string | number | undefined>} [params]
 * @returns {string}
 */
export function text(id, params = {}) {
  if (!Object.hasOwn(TEXTS, id)) throw new StowError('unknown_text', 'unknown text id');
  return TEXTS[id].wording.replace(PLACEHOLDER, (_match, name) => {
    const value = Object.hasOwn(params, name) ? params[name] : undefined;
    if (typeof value !== 'string' && typeof value !== 'number') throw new StowError('text_param', `missing text parameter ${name}`);
    return String(value);
  });
}
