// @ts-check
// Address choice for the pairing listener (api-link-v1 section 6.4, spec 2.4 step 1, S34).

/** Interface-name prefixes that look virtual (case-insensitive). */
export const VIRTUAL_PREFIXES = Object.freeze([
  'utun', 'tun', 'wg', 'tailscale', 'docker', 'br-', 'vEthernet', 'vmnet', 'virbr', 'veth', 'vboxnet', 'bridge',
]);

/** @typedef {ReturnType<typeof import('node:os').networkInterfaces>} Interfaces */
/** @typedef {{ n: number, address: string, iface: string }} AddressCandidate */
/** @typedef {{ kind: 'one', address: string, iface: string } | { kind: 'ask', candidates: AddressCandidate[], note?: 'wsl' | 'ssh' } | { kind: 'refused', reason: 'public' | 'none' | 'not_local' }} AddressChoice */

const IPV4_RE = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/;

/**
 * @param {string} ip
 * @returns {boolean}
 */
export function isRfc1918(ip) {
  const m = IPV4_RE.exec(ip);
  if (m === null) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some((octet) => octet > 255)) return false;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * @param {string} ifaceName
 * @returns {boolean}
 */
export function looksVirtual(ifaceName) {
  const name = ifaceName.toLowerCase();
  return VIRTUAL_PREFIXES.some((prefix) => name.startsWith(prefix.toLowerCase()));
}

/**
 * Decision, first match wins: `--ip` given; no candidate; one routed candidate on a real
 * interface; one other candidate; several candidates.
 * `via` (S213): the helper runs in WSL or over ssh, so an address that would be taken silently is asked about, with the reason in `note`.
 * @param {{ interfaces: Interfaces, routeIp: string | null, ip?: string, allowLoopback?: boolean, via?: 'wsl' | 'ssh' }} o
 * @returns {AddressChoice}
 */
export function selectPairingAddress(o) {
  const found = [];
  for (const [iface, addresses] of Object.entries(o.interfaces)) {
    for (const entry of addresses ?? []) {
      if (entry.family !== 'IPv4') continue;
      const usable = o.allowLoopback === true ? isRfc1918(entry.address) || entry.address === '127.0.0.1' : isRfc1918(entry.address) && !entry.internal;
      if (usable) found.push({ address: entry.address, iface });
    }
  }
  // the address that routes to the outside goes first, so the default answer is the one a phone on the same Wi-Fi can reach
  found.sort((a, b) => Number(b.address === o.routeIp) - Number(a.address === o.routeIp));
  const candidates = found.map((c, i) => ({ n: i + 1, address: c.address, iface: c.iface }));

  if (o.ip !== undefined) {
    if (!isRfc1918(o.ip) && !(o.allowLoopback === true && o.ip === '127.0.0.1')) return { kind: 'refused', reason: 'public' };
    const chosen = candidates.find((c) => c.address === o.ip);
    return chosen === undefined ? { kind: 'refused', reason: 'not_local' } : { kind: 'one', address: chosen.address, iface: chosen.iface };
  }
  if (candidates.length === 0) return { kind: 'refused', reason: 'none' };
  const [first] = candidates;
  if (o.via === undefined && candidates.length === 1 && first.address === o.routeIp && !looksVirtual(first.iface)) return { kind: 'one', address: first.address, iface: first.iface };
  return o.via === undefined ? { kind: 'ask', candidates } : { kind: 'ask', candidates, note: o.via };
}
