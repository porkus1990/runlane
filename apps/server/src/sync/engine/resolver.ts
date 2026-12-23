import type { AppContext } from '../../context.ts';
import type { ResolveConnector } from './types.ts';

const resolvers = new WeakMap<AppContext, ResolveConnector>();

/** The connector registry (SY-9) or a test fake registers itself here; without one no connector is available. */
export function setConnectorResolver(ctx: AppContext, resolver: ResolveConnector): void {
  resolvers.set(ctx, resolver);
}

export const connectorResolverOf =
  (ctx: AppContext): ResolveConnector =>
  (name) =>
    resolvers.get(ctx)?.(name);
