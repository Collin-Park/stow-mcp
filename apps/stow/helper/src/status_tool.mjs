// @ts-check
// The helper's own tool (api-link-v1 section 7.4). Never in src/tools.json; answered by the helper alone.

/** @typedef {import('./cli.mjs').ToolDef} ToolDef */

/** @type {ToolDef} */
export const STATUS_TOOL = Object.freeze({
  name: 'stow_status',
  title: 'Stow connection status',
  description: 'Checks whether the phone running Stow can be reached from this computer right now. Reports "reachable" or the likely causes. Reads nothing from the phone.',
  inputSchema: Object.freeze({ type: 'object', properties: Object.freeze({}) }),
});
