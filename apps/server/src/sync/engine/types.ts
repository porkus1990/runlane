import type { Connector, ConnectorContext } from '@runlane/sync-sdk';
import type { SyncBoardRow, SyncLinkRow, SyncSourceRow } from '@runlane/db';
import type { SyncMapping } from '@runlane/shared';

/**
 * Resolves a connector by name. Returns a factory (`create` may be async, like the registry of the plugin
 * connectors); `undefined` means the connector is not installed.
 */
export type ResolveConnector = (
  name: string,
) => { create(config: unknown): Connector | Promise<Connector> } | undefined;

export interface ExternalColumn {
  id: string;
  title: string;
}

export interface EngineDeps {
  resolveConnector: ResolveConnector;
  /** Context for connector calls (fetcher, credentials of the source's connection). Default: from the server context. */
  contextFor?: (source: SyncSourceRow, signal: AbortSignal) => ConnectorContext;
  /** Mapping for a board that is connected automatically (`auto_create`). Default: derived from the board's columns. */
  profileFor?: (
    source: SyncSourceRow,
    board: SyncBoardRow,
    columns: ExternalColumn[],
  ) => SyncMapping;
  /**
   * Links that another path syncs right now (E-54: `git-issues` links of repositories the old issue service covers
   * while `RUNLANE_ISSUE_SYNC_ENGINE` is off). A held link is not run, not by the schedule and not by hand.
   */
  isHeld?: (link: SyncLinkRow, source: SyncSourceRow) => boolean;
  /** Fixed-text operator alert (`notifier.alert`). */
  alert?: (code: 'sync_failing') => void;
  now?: () => Date;
  random?: () => number;
  /** Parallel runs; default from `RUNLANE_SYNC_MAX_PARALLEL`. */
  maxParallel?: number;
  /** Attempts per outgoing change before it is a dead letter; default `RUNLANE_SYNC_PUSH_MAX_ATTEMPTS`. */
  pushMaxAttempts?: number;
  /** Longest time one run may take. */
  runTimeoutMs?: number;
  /** Lease of a run job. */
  leaseMs?: number;
  /** First backoff step after a transient failure. */
  backoffBaseMs?: number;
  log?: (message: string, error?: unknown) => void;
}

export interface RunOptions {
  /** Manual run: changes that ran out of attempts (dead letters) are tried again. */
  retryDead?: boolean;
  /** Called as soon as the run is recorded. */
  onStart?: (runId: string) => void;
}

export type RunOutcome =
  | {
      status: 'succeeded' | 'failed';
      runId: string;
      counts: Record<string, number>;
      errorCode: string | null;
    }
  | { status: 'busy' }
  | { status: 'skipped'; reason: 'paused' | 'missing' | 'held' };
