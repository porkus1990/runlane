import type { ApiScope } from '@werkbank/shared';
import type { Auth } from './auth/guard.ts';
import type { AppContext } from './context.ts';

declare module 'fastify' {
  interface FastifyInstance {
    ctx: AppContext;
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
