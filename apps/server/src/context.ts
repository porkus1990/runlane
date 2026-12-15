import type { DatabaseHandle, Repositories } from '@werkbank/db';
import type { Redactor } from '@werkbank/shared';
import type { LiveAccess } from './auth/live.ts';
import type { Config } from './config.ts';
import type { ConnectionService } from './connections/service.ts';
import type { EventHub } from './events.ts';
import type { Lookup } from './notify/safe-url.ts';

/** Shared services, available in every module as `app.ctx`. */
export interface AppContext {
  config: Config;
  db: DatabaseHandle;
  repos: Repositories;
  live: LiveAccess;
  events: EventHub;
  /** Register secrets here as soon as they are decrypted. */
  redactor: Redactor;
  /** HTTP client for calls to foreign services. */
  fetcher: typeof fetch;
  /** DNS, for checking outgoing addresses. */
  lookup: Lookup;
  /** Connections to foreign services; `getSecret` is the only way to their secrets. */
  connections: ConnectionService;
  /** One-time token for creating the owner account; `null` once an owner exists. */
  setupToken: string | null;
}
