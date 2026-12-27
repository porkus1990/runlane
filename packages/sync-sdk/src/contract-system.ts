import type { SyncErrorKind } from './errors.ts';

export type ContractOp = 'listBoards' | 'pull' | 'push' | 'addComment' | 'probe';

export interface InjectedFailure {
  kind: SyncErrorKind;
  retryAfterMs?: number;
  /** The external system echoes this text in its error response (used to prove secrets are scrubbed). */
  leak?: string;
}

/**
 * Control handle on the (fake or stubbed) external system behind a connector. Every connector's test implements it
 * once, usually on top of a local test double of the real API, and then calls `runConnectorContract`.
 */
export interface ContractSystem {
  /** Back to an empty system; clears injected failures and caps. */
  reset(): void;
  /** Creates `count` boards (ids returned in listing order) with no items. */
  seedBoards(count: number): string[];
  /** Adds `count` items to a board; returns their external ids. */
  seedItems(boardId: string, count: number): string[];
  /** Changes an item in the system itself (bumps version and update time). */
  updateItem(boardId: string, externalId: string, fields: Record<string, string>): void;
  /** Deletes an item in the system itself. */
  deleteItem(boardId: string, externalId: string): void;
  /** Number of live (not deleted) items on a board; used to prove idempotency. */
  itemCount(boardId: string): number;
  /** The next call of `op` fails with the given failure. */
  failNext(op: ContractOp, failure: InjectedFailure): void;
  /** The next call of `op` never answers until its signal aborts. */
  hangNext(op: ContractOp): void;
  /** Number of calls of `op` that reached the system (not counting calls refused before sending). */
  callCount(op: ContractOp): number;
  /**
   * The system can only deliver `limit` boards/items per listing no matter how far one pages (like a search that
   * stops at 1000 hits). `null` removes the cap. Optional: connectors for systems without such a cap omit it.
   */
  setHardCap?(limit: number | null): void;
}
