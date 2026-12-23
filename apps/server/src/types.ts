import type { ApiScope } from '@runlane/shared';
import type { Auth } from './auth/guard.ts';
import type { AppContext } from './context.ts';
import type { RouteEntry } from './openapi/build.ts';
import type { HttpMetrics } from './metrics/http.ts';

declare module 'fastify' {
  interface FastifyInstance {
    ctx: AppContext;
    httpMetrics: HttpMetrics;
    /** Every registered route (method, pattern, config); the source of the OpenAPI document. */
    routeTable: RouteEntry[];
  }
  interface FastifyRequest {
    auth: Auth | null;
  }
  interface FastifyContextConfig {
    public?: boolean;
    sessionOnly?: boolean;
    ownerOnly?: boolean;
    scopes?: ApiScope[];
  }
}
