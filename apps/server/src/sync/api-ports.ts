/**
 * Narrow interfaces between the sync API (`modules/sync.ts`, SY-4) and the parts built in parallel:
 * the engine (SY-3a/3b, `sync/engine*`) and the connector registry (SY-9, `sync/registry.ts`).
 *
 * The API only talks to `ctx.sync` (`SyncServices`). It is optional: without it the routes that need
 * the engine or the registry answer 503 `sync.unavailable`; list and read routes keep working from the
 * database. Tests plug in fakes; the coordinator connects the real engine and registry when merging by
 * assigning `ctx.sync` (see `app.ts`).
 *
 * Contract for implementers:
 * - Methods throw `AppError` with a `sync.*` code for expected failures (the API passes them through).
 * - `resolveConflict` does the actual write and must NOT write the audit entry `sync.conflict_resolved`;
 *   the route does that (it knows the actor and the project).
 * - Nothing here carries secrets; previews carry foreign titles (shortened), never full texts.
 */
import type { SyncMapping } from '@runlane/shared';

export interface ConnectorInfo {
  /** Stable machine name, e.g. `git-files`. */
  name: string;
  version: string;
  title: string;
  capabilities: string[];
  /** JSON Schema of the configuration (`z.toJSONSchema(configSchema)`). */
  configSchema: Record<string, unknown>;
  /**
   * Validates a source configuration against the connector's schema. On success returns the parsed
   * (normalised) configuration; unknown fields must be rejected by the schema.
   */
  validateConfig(
    config: unknown,
  ):
    | { ok: true; config: Record<string, unknown> }
    | { ok: false; issues: { path: string; message: string }[] };
}

export interface SyncRegistryApi {
  list(): ConnectorInfo[];
  get(name: string): ConnectorInfo | undefined;
  /** A stored mapping profile of a connector (e.g. "personal-cockpit"), or `undefined`. */
  profile(connector: string, name: string): SyncMapping | undefined;
}

export interface PreviewChange {
  kind: 'create' | 'update' | 'archive' | 'conflict' | 'push';
  external_id: string;
  /** Shortened foreign title for display (at most 200 characters), may be empty. */
  title: string;
  /** Names of the fields that would change (names only, no values). */
  fields: string[];
}

export interface SyncPreview {
  changes: PreviewChange[];
  /** Number of changes found in total (may exceed `changes.length`). */
  total: number;
  /** True if the connector or the engine cut the examination short. */
  truncated: boolean;
}

export interface SyncEngineApi {
  /** Starts a pull (and push for `two_way`) of one link now; resolves with the run once it is recorded. */
  runNow(linkId: string): Promise<{ runId: string }>;
  /** Dry run: what a run would change, without writing anything. At most `limit` changes. */
  previewLink(linkId: string, options: { limit: number }): Promise<SyncPreview>;
  /** Runs board discovery of a source now. */
  discover(sourceId: string): Promise<{ runId: string }>;
  /** What the link may send has changed: keep it listed until sent, and send it soon. */
  linkChanged(linkId: string): void;
  /** Settles an open conflict on the chosen side (executes the write). */
  resolveConflict(conflictId: string, choice: 'external' | 'local', actor: string): Promise<void>;
  /** Both current values of an open conflict, read afresh (the database keeps only hashes). Writes nothing. */
  conflictValues(conflictId: string): Promise<ConflictValuesView>;
  /** Open hints of a card with both current values. Writes nothing. */
  cardHints(projectId: string, cardId: string): Promise<CardHintsView>;
  /** Takes over (`external`) or dismisses (`local`) exactly these open hints of a card; all or nothing. */
  resolveHints(
    projectId: string,
    cardId: string,
    hints: { id: string; seen: string }[],
    choice: 'external' | 'local',
    actor: string,
  ): Promise<{ resolved: number }>;
}

export interface CardHintsView {
  /** `local`/`external` are text (at most 2000 characters); both `null` for the field `deleted`. */
  hints: (ConflictValuesView & { id: string; local_changed: boolean; seen: string })[];
  /** Card values that did not reach the source. */
  unsent: {
    field: string;
    reason:
      | 'unknown_status'
      | 'rejected'
      | 'waiting_review'
      | 'review_rejected'
      | 'unreachable'
      | 'gone'
      | 'import_only'
      | 'pending';
    url: string | null;
    link_id: string;
  }[];
  /** Where the card comes from, `null` if it is not linked. */
  source: { id: string; name: string } | null;
}

export interface ConflictValuesView {
  field: string;
  /** Current card value as text (at most 2000 characters), `null` if the card is gone. */
  local: string | null;
  /** Current external value as text (at most 2000 characters), `null` if it could not be read. */
  external: string | null;
  external_error: 'unreadable' | 'missing' | null;
}

export interface SyncServices {
  engine: SyncEngineApi;
  registry: SyncRegistryApi;
}
