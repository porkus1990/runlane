import type { DatabaseHandle, Repositories } from '@runlane/db';
import type { Redactor } from '@runlane/shared';
import type { AuthPending } from './auth/pending.ts';
import type { LoginGuard } from './auth/login-guard.ts';
import type { LiveAccess } from './auth/live.ts';
import type { Config } from './config.ts';
import type { ConnectionService } from './connections/service.ts';
import type { EventHub } from './events.ts';
import type { Lookup } from './notify/safe-url.ts';
import type { SyncServices } from './sync/api-ports.ts';

/** Shared services, available in every module as `app.ctx`. */
export interface AppContext {
  config: Config;
  db: DatabaseHandle;
  repos: Repositories;
  live: LiveAccess;
  /** Failed-login counters and back-off. */
  loginGuard: LoginGuard;
  /** Open OIDC and Google flows (database, one-time, five minutes). */
  authPending: AuthPending;
  events: EventHub;
  /** Register secrets here as soon as they are decrypted. */
  redactor: Redactor;
  /** HTTP client for calls to foreign services. */
  fetcher: typeof fetch;
  /** For push services: public targets only, bound to the checked address. */
  pushFetcher: typeof fetch;
  /** DNS, for checking outgoing addresses. */
  lookup: Lookup;
  /** Connections to foreign services; `getSecret` is the only way to their secrets. */
  connections: ConnectionService;
  /** One-time token for creating the owner account; `null` once an owner exists. */
  setupToken: string | null;
  /** Sync engine and connector registry (SY-3, SY-9); optional until they are wired in. */
  sync?: SyncServices;
}
