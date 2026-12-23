import type { AppContext } from '../context.ts';

/**
 * False while the configured owner subject has not been confirmed by a sign-in (the first owner
 * sign-in stores it in the identity table). Hints at typos and a wrong provider; never blocks.
 */
export function oidcOwnerBound(ctx: AppContext): boolean {
  const policy = ctx.config.oidc;
  return !policy || !!ctx.repos.access.bySubject(policy.issuer, policy.owner);
}
