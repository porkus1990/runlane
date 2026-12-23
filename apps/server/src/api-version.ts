/**
 * API versioning (HA-1). `/api/v1/...` is the versioned prefix; `/api/...` stays as a deprecated
 * alias. The prefix is stripped before routing (`rewriteUrl`), so both paths reach the same route
 * with the same guard and the same permission class: there is only one route table.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';

export const API_VERSION_PREFIX = '/api/v1';

const VERSIONED = /^\/api\/v1(?=\/|\?|$)/;

/** Fastify `rewriteUrl`: `/api/v1/x?y` becomes `/api/x?y`. */
export function rewriteVersionedUrl(url: string): string {
  return VERSIONED.test(url) ? '/api' + url.slice(API_VERSION_PREFIX.length) : url;
}

/**
 * Paths that external systems have configured (webhook URLs, runner and event streams, MCP clients,
 * identity provider redirects). They keep working under the old path and are not marked deprecated.
 */
const COMPATIBLE = [
  /^\/api\/webhooks(\/|$)/,
  /^\/api\/sync\/hooks\//,
  /^\/api\/runners\/ws(\?|$)/,
  /^\/api\/events(\?|$)/,
  /^\/api\/mcp(\/|\?|$)/,
  /^\/api\/auth\/oidc\//,
  /^\/api\/google\/callback(\?|$)/,
  /^\/api\/plugin-token(\?|$)/,
];

export function isDeprecatedAlias(originalUrl: string): boolean {
  if (!originalUrl.startsWith('/api/') || VERSIONED.test(originalUrl)) return false;
  return !COMPATIBLE.some((pattern) => pattern.test(originalUrl));
}

/** Adds `Deprecation` and `Link: <successor>` to answers on the unversioned alias. */
export function markDeprecated(request: FastifyRequest, reply: FastifyReply): void {
  const url = request.originalUrl;
  if (!isDeprecatedAlias(url)) return;
  const path = url.split('?')[0]!;
  reply.header('Deprecation', 'true');
  reply.header(
    'Link',
    `<${API_VERSION_PREFIX}${path.slice('/api'.length)}>; rel="successor-version"`,
  );
}
