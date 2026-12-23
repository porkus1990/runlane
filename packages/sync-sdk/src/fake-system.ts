import { SyncError } from './errors.ts';
import type { ContractOp, ContractSystem, InjectedFailure } from './contract-system.ts';
import type { Change, ChangeResult } from './schemas.ts';

export interface FakeItem {
  externalId: string;
  version: number;
  updatedAt: string;
  fields: Record<string, string>;
  deleted: boolean;
  comments: { id: string; body: string; createdAt: string }[];
}

export interface FakeBoard {
  boardId: string;
  name: string;
  updatedAt: string;
  columns: { id: string; title: string }[];
  items: Map<string, FakeItem>;
}

/** Fields the fake knows; `created_by` is read-only. */
export const FAKE_FIELDS = [
  { key: 'title', label: 'Title', type: 'string', writable: true },
  { key: 'text', label: 'Text', type: 'text', writable: true },
  { key: 'status', label: 'Status', type: 'string', writable: true },
  { key: 'created_by', label: 'Created by', type: 'string', writable: false },
] as const;

const WRITABLE = new Set<string>(FAKE_FIELDS.filter((f) => f.writable).map((f) => f.key));
const BASE_TIME = Date.UTC(2026, 0, 1);

/** In-memory external system with several boards, versions, deletions and controllable failures. */
export class FakeSystem implements ContractSystem {
  boards = new Map<string, FakeBoard>();
  private tick = 0;
  private idCounter = 0;
  private failures = new Map<ContractOp, InjectedFailure[]>();
  private hangs = new Set<ContractOp>();
  private calls = new Map<ContractOp, number>();
  private pushed = new Map<string, ChangeResult>();
  private commented = new Map<string, string>();
  private cap: number | null = null;

  reset(): void {
    this.boards.clear();
    this.failures.clear();
    this.hangs.clear();
    this.calls.clear();
    this.pushed.clear();
    this.commented.clear();
    this.cap = null;
  }

  now(): string {
    this.tick += 1;
    return new Date(BASE_TIME + this.tick * 1000).toISOString();
  }

  private nextId(prefix: string): string {
    this.idCounter += 1;
    return `${prefix}-${String(this.idCounter).padStart(6, '0')}`;
  }

  seedBoards(count: number): string[] {
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const boardId = this.nextId('board');
      this.boards.set(boardId, {
        boardId,
        name: `Board ${boardId}`,
        updatedAt: this.now(),
        columns: [
          { id: 'open', title: 'Open' },
          { id: 'done', title: 'Done' },
        ],
        items: new Map(),
      });
      ids.push(boardId);
    }
    return ids;
  }

  seedItems(boardId: string, count: number): string[] {
    const board = this.mustBoard(boardId);
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1)
      ids.push(this.createItem(board, { title: `Item ${i}`, status: 'open' }).externalId);
    return ids;
  }

  createItem(board: FakeBoard, fields: Record<string, string>): FakeItem {
    const item: FakeItem = {
      externalId: this.nextId('item'),
      version: 1,
      updatedAt: this.now(),
      fields: { created_by: 'fake', ...fields },
      deleted: false,
      comments: [],
    };
    board.items.set(item.externalId, item);
    return item;
  }

  updateItem(boardId: string, externalId: string, fields: Record<string, string>): void {
    const item = this.mustItem(boardId, externalId);
    Object.assign(item.fields, fields);
    item.version += 1;
    item.updatedAt = this.now();
  }

  deleteItem(boardId: string, externalId: string): void {
    const item = this.mustItem(boardId, externalId);
    item.deleted = true;
    item.version += 1;
    item.updatedAt = this.now();
  }

  itemCount(boardId: string): number {
    return [...this.mustBoard(boardId).items.values()].filter((i) => !i.deleted).length;
  }

  failNext(op: ContractOp, failure: InjectedFailure): void {
    this.failures.set(op, [...(this.failures.get(op) ?? []), failure]);
  }

  hangNext(op: ContractOp): void {
    this.hangs.add(op);
  }

  callCount(op: ContractOp): number {
    return this.calls.get(op) ?? 0;
  }

  setHardCap(limit: number | null): void {
    this.cap = limit;
  }

  get hardCap(): number | null {
    return this.cap;
  }

  mustBoard(boardId: string): FakeBoard {
    const board = this.boards.get(boardId);
    if (!board) throw new SyncError('not_found', 'Board not found.');
    return board;
  }

  private mustItem(boardId: string, externalId: string): FakeItem {
    const item = this.mustBoard(boardId).items.get(externalId);
    if (!item) throw new SyncError('not_found', 'Item not found.');
    return item;
  }

  /**
   * Called by the connector for each request that reaches the system: counts it, then applies hangs and injected
   * failures. Returns the failure so the connector can build a scrubbed error from the system's "response text".
   */
  async enter(op: ContractOp, signal: AbortSignal): Promise<InjectedFailure | null> {
    this.calls.set(op, (this.calls.get(op) ?? 0) + 1);
    if (this.hangs.delete(op)) {
      await new Promise<never>((_, reject) => {
        const onAbort = () => reject(new SyncError('transient', 'Request aborted.'));
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      });
    }
    const queue = this.failures.get(op);
    return queue?.shift() ?? null;
  }

  /** Applies one change idempotently (same key = stored result). */
  applyChange(boardId: string, change: Change): ChangeResult {
    const memo = `${boardId}:${change.idempotencyKey}`;
    const known = this.pushed.get(memo);
    if (known) return known;
    const result = this.applyOnce(boardId, change);
    if (result.status === 'applied') this.pushed.set(memo, result);
    return result;
  }

  private applyOnce(boardId: string, change: Change): ChangeResult {
    const { idempotencyKey } = change;
    const board = this.mustBoard(boardId);
    if (Object.keys(change.fields).some((k) => !WRITABLE.has(k))) {
      return { status: 'rejected', idempotencyKey, code: 'field_not_writable' };
    }
    const fields: Record<string, string> = {};
    for (const [key, value] of Object.entries(change.fields)) {
      if (typeof value !== 'string')
        return { status: 'rejected', idempotencyKey, code: 'invalid_value' };
      fields[key] = value;
    }
    if (change.op === 'create') {
      const item = this.createItem(board, fields);
      return {
        status: 'applied',
        idempotencyKey,
        externalId: item.externalId,
        version: String(item.version),
      };
    }
    const item = change.externalId ? board.items.get(change.externalId) : undefined;
    if (!item || item.deleted) return { status: 'rejected', idempotencyKey, code: 'not_found' };
    if (String(item.version) !== change.baseVersion) {
      return {
        status: 'conflict',
        idempotencyKey,
        code: 'version_mismatch',
        currentVersion: String(item.version),
      };
    }
    if (change.op === 'delete') this.deleteItem(boardId, item.externalId);
    else this.updateItem(boardId, item.externalId, fields);
    return {
      status: 'applied',
      idempotencyKey,
      externalId: item.externalId,
      version: String(item.version),
    };
  }

  addComment(boardId: string, externalId: string, idempotencyKey: string, body: string): string {
    const memo = `${boardId}:${externalId}:${idempotencyKey}`;
    const known = this.commented.get(memo);
    if (known) return known;
    const item = this.mustItem(boardId, externalId);
    const id = this.nextId('comment');
    item.comments.push({ id, body, createdAt: this.now() });
    this.commented.set(memo, id);
    return id;
  }
}

export function createFakeSystem(): FakeSystem {
  return new FakeSystem();
}
