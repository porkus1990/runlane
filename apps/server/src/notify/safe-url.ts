/**
 * Checks for outgoing addresses of notifications. ntfy is configured by the owner and may be in
 * the own network (same rule as Git servers, `parseBaseUrl`). A push endpoint comes from a browser
 * and must be a public https host.
 */
import { isIP } from 'node:net';
import { isPublicAddress, systemResolve, type Resolve } from '@runlane/providers';

export { isPublicAddress };
export type Lookup = Resolve;
export const systemLookup: Lookup = systemResolve;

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
