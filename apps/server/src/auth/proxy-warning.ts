import type { FastifyInstance } from 'fastify';

/**
 * Warns once when requests carry forwarding headers although no trusted proxy is configured:
 * then every client looks like the proxy, and per-address protections act on all users at once.
 */
export function warnMissingProxyConfig(app: FastifyInstance, trustProxy: false | string): void {
  if (trustProxy !== false) return;
  let warned = false;
  app.addHook('onRequest', async (request) => {
    if (warned || (!request.headers['x-forwarded-for'] && !request.headers.forwarded)) return;
    warned = true;
    request.log.warn(
      'Anfragen mit X-Forwarded-For/Forwarded, aber RUNLANE_TRUST_PROXY ist nicht gesetzt: Schutz je Client-Adresse sieht nur den Proxy. Siehe docs/betrieb.md.',
    );
  });
}
