/**
 * Checks for outgoing addresses of notifications. ntfy is configured by the owner and may be in
 * the own network (same rule as Git servers, `parseBaseUrl`). A push endpoint comes from a browser
 * and must be a public https host.
 */
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

export type Lookup = (host: string) => Promise<{ address: string; family: number }[]>;

export const systemLookup: Lookup = (host) => lookup(host, { all: true });

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
// Everything outside global unicast 2000::/3, which also covers mapped IPv4 and loopback.
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  return family === 6 && globalV6.check(address, 'ipv6');
}

export async function isPushEndpoint(endpoint: string, resolve: Lookup): Promise<boolean> {
  if (!URL.canParse(endpoint)) return false;
  const url = new URL(endpoint);
  const host = url.hostname;
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  if (host.startsWith('[') || isIP(host) || !host.includes('.')) return false;
  if (/\.(localhost|local|internal|home\.arpa)\.?$/i.test(host)) return false;
  try {
    const addresses = await resolve(host);
    return addresses.length > 0 && addresses.every((a) => isPublicAddress(a.address));
  } catch {
    return false;
  }
}
