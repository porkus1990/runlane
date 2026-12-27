/**
 * What a connector gets for the connection of a source. A token connection hands over its secret. A GitHub App
 * connection never does (its secret is the private key of the app): only the built-in `git-issues` connector may use
 * it, and gets short-lived installation tokens, one per repository, from the server's GitHub App function. They are
 * held in memory only, never stored and never logged.
 */
import type { SyncSourceRow } from '@runlane/db';
import type { RepoRef } from '@runlane/providers';
import { SyncError } from '@runlane/sync-sdk';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import {
  appSelection,
  githubAppProviderFetch,
  githubAppToken,
  isGithubApp,
} from '../git/github-app.ts';
import { GIT_ISSUES_CONNECTOR, type AppAccess } from './connectors/git-issues.ts';

/** How long a token is used again (GitHub lets it live for an hour). */
const REUSE_MS = 10 * 60_000;

type Cache = Map<string, { token: string; until: number }>;
const caches = new WeakMap<AppContext, Cache>();

export function appConnectionOf(ctx: AppContext, source: SyncSourceRow): string | null {
  return isGithubApp(ctx, source.connection_id) ? source.connection_id : null;
}

/** Stands for an app connection where state is kept per credential: tokens change, the connection does not. */
export const appIdentity = (connectionId: string) => `app:${connectionId}`;

function failure(error: unknown): SyncError {
  if (error instanceof SyncError) return error;
  return error instanceof AppError && error.statusCode < 500
    ? new SyncError('unauthorized', 'The GitHub App does not grant this repository.')
    : new SyncError('transient', 'GitHub could not be reached.');
}

function appAccess(
  ctx: AppContext,
  connectionId: string,
  purpose: string,
  now: () => number,
): AppAccess {
  const cache = caches.get(ctx) ?? new Map();
  caches.set(ctx, cache);
  return {
    identity: appIdentity(connectionId),
    repositories: () => {
      const config = ctx.repos.connections.get(connectionId)?.config as {
        allowed?: number[];
        repositories?: { id: number; owner: string; name: string; archived?: boolean }[];
      };
      return (config?.repositories ?? [])
        .filter((r) => !r.archived && config.allowed?.includes(r.id))
        .map((r) => ({ owner: r.owner, name: r.name }));
    },
    async forRepo(repo: RepoRef, write: boolean) {
      try {
        // Checked on every use: a repository taken away from the app stops at once.
        appSelection(ctx, connectionId, repo);
        const fetcher = githubAppProviderFetch(ctx, connectionId, repo);
        const stamp = ctx.repos.connections.get(connectionId)?.updated_at;
        const key = [connectionId, stamp, repo.owner, repo.name, write].join('|').toLowerCase();
        let held = cache.get(key);
        if (!held || held.until <= now()) {
          const token = await githubAppToken(
            ctx,
            connectionId,
            repo,
            { actor: 'system', purpose },
            write ? 'issues' : 'read',
          );
          for (const [other, entry] of cache) if (entry.until <= now()) cache.delete(other);
          cache.set(key, (held = { token, until: now() + REUSE_MS }));
        }
        return { token: held.token, fetch: fetcher };
      } catch (error) {
        throw failure(error);
      }
    },
  };
}

export function sourceCredentials(
  ctx: AppContext,
  source: SyncSourceRow,
  purpose: string,
  now: () => number = Date.now,
): Record<string, unknown> {
  const connectionId = source.connection_id;
  if (!connectionId) return {};
  if (appConnectionOf(ctx, source)) {
    const config = source.config as { provider?: unknown; base_url?: unknown };
    // An app token must only ever go to GitHub.
    if (
      source.connector !== GIT_ISSUES_CONNECTOR ||
      (config.provider ?? 'github') !== 'github' ||
      config.base_url !== undefined
    )
      throw new SyncError(
        'unauthorized',
        'A GitHub App connection cannot be used for this source.',
      );
    return { app: appAccess(ctx, connectionId, purpose, now) };
  }
  try {
    return { token: ctx.connections.getSecret(connectionId, { actor: 'system', purpose }) };
  } catch {
    throw new SyncError('unauthorized', 'The connection of the source has no usable secret.');
  }
}
