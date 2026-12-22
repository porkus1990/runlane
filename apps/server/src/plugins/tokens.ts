/**
 * Tickets with which the gateway of a run fetches access tokens. Kept in memory: a ticket is only
 * valid while its run is active, and `redeem` tickets work once.
 */
import { includesDocuments } from '../connections/google.ts';
import { revision } from '../flows/http.ts';
import { randomBytes } from 'node:crypto';
import { isFinalStatus } from '@werkbank/shared';
import type { AppContext } from '../context.ts';

export const TOKEN_PATH = '/api/plugin-token';

interface Entry {
  runId: string;
  connectionId: string;
  once: boolean;
  stamp: string;
  grant?: (() => boolean) | undefined;
}

/** The public address first; loopback covers the embedded runner if that is not reachable. */
export const tokenUrls = (ctx: AppContext): string[] => [
  ...new Set([
    `${ctx.config.publicUrl}${TOKEN_PATH}`,
    `http://127.0.0.1:${ctx.config.port}${TOKEN_PATH}`,
  ]),
];

function createPluginTokens(ctx: AppContext) {
  const entries = new Map<string, Entry>();

  const active = (runId: string) => {
    const run = ctx.repos.runs.get(runId);
    return run !== undefined && run !== null && !isFinalStatus(run.status);
  };

  const add = (entry: Entry): string => {
    const ticket = randomBytes(32).toString('base64url');
    entries.set(ticket, entry);
    return ticket;
  };

  return {
    issue(runId: string, connectionId: string, grant?: () => boolean): string {
      for (const [ticket, entry] of entries) {
        if (!active(entry.runId)) entries.delete(ticket);
      }
      return add({ runId, connectionId, stamp: revision(ctx, connectionId), once: true, grant });
    },

    /** `null` if the ticket is unknown, spent or its run is over. */
    async redeem(ticket: string): Promise<{ access_token: string; renew: string } | null> {
      const entry = entries.get(ticket);
      if (!entry) return null;
      // Spent before the first await, so that it cannot be used twice in parallel.
      if (entry.once) entries.delete(ticket);
      const valid = () =>
        active(entry.runId) &&
        (entry.grant?.() ?? true) &&
        !!ctx.repos.connections.get(entry.connectionId)?.secret_ref &&
        !includesDocuments(ctx.connections.get(entry.connectionId).scopes) &&
        entry.stamp === revision(ctx, entry.connectionId);
      if (!valid()) return null;
      const access_token = await ctx.connections.googleAccessToken(
        entry.connectionId,
        {
          actor: `agent:${entry.runId}`,
          purpose: 'plugin.run',
        },
        entry.grant !== undefined,
      );
      if (!valid()) return null;
      const renew = entry.once ? add({ ...entry, once: false }) : ticket;
      return { access_token, renew };
    },
  };
}

const stores = new WeakMap<AppContext, ReturnType<typeof createPluginTokens>>();

export function pluginTokens(ctx: AppContext) {
  let store = stores.get(ctx);
  if (!store) stores.set(ctx, (store = createPluginTokens(ctx)));
  return store;
}
