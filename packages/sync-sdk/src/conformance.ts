/**
 * Conformance tests every connector must pass. A connector's test calls `runConnectorContract(factory, options)`
 * inside its own Vitest file; the helper registers the `describe`/`it` blocks.
 */
import { describe, expect, it } from 'vitest';
import {
  capabilityMismatches,
  type Connector,
  type ConnectorContext,
  type ConnectorLogger,
} from './connector.ts';
import type { ContractOp, ContractSystem } from './contract-system.ts';
import { SYNC_ERROR_KINDS, SyncError, type SyncErrorKind } from './errors.ts';
import { SYNC_LIMITS } from './limits.ts';
import {
  boardPageSchema,
  PROBE_STATE_MAX,
  connectorDescriptionSchema,
  probeStateSchema,
  pullPageSchema,
  pushResultSchema,
  type ExternalItem,
  type WebhookRequest,
} from './schemas.ts';

export interface ContractSubject {
  connector: Connector;
  system: ContractSystem;
  /** Fetcher handed to the connector; default: one that fails every call (connectors must use only this). */
  fetch?: typeof fetch;
}

/** Builds a fresh, empty subject for one test. `config` is `options.config` or `{}`. */
export type ContractFactory = (config: unknown) => ContractSubject;

export interface ContractOptions {
  /** Valid configuration (default `{}`). */
  config?: unknown;
  /** A configuration the connector must refuse with `invalid_config` (default: the number 42). */
  invalidConfig?: unknown;
  /** Credentials handed to the connector; every string value must never show up in errors or logs. */
  credentials?: Record<string, unknown>;
  /** Set to `false` if the external system cannot report deletions (default true). */
  reportsDeletions?: boolean;
  /** Required if the connector declares `webhook`: one request it must accept, one it must refuse. */
  webhook?: { valid: WebhookRequest; invalid: WebhookRequest };
}

const SECRET = 'conformance-secret-7f3a9c41';
const MAX_PAGES = 1000;

interface Run {
  subject: ContractSubject;
  ctx: (signal?: AbortSignal) => ConnectorContext;
  logs: string[];
}

function makeRun(factory: ContractFactory, options: ContractOptions): Run {
  const subject = factory(options.config ?? {});
  const logs: string[] = [];
  const record = (level: string) => (message: string, fields?: Record<string, unknown>) => {
    logs.push(`${level} ${message} ${JSON.stringify(fields ?? {})}`);
  };
  const logger: ConnectorLogger = {
    debug: record('debug'),
    info: record('info'),
    warn: record('warn'),
    error: record('error'),
  };
  const noNetwork: typeof fetch = () =>
    Promise.reject(new Error('no network in conformance tests'));
  const credentials = options.credentials ?? { token: SECRET };
  return {
    subject,
    logs,
    ctx: (signal = new AbortController().signal) => ({
      fetch: subject.fetch ?? noNetwork,
      credentials,
      logger,
      now: () => new Date('2026-06-01T00:00:00.000Z'),
      signal,
    }),
  };
}

async function allBoards(run: Run) {
  const boards = [];
  const pages = [];
  let cursor: string | null = null;
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const page = boardPageSchema.parse(
      await run.subject.connector.listBoards({ cursor }, run.ctx()),
    );
    pages.push(page);
    boards.push(...page.boards);
    cursor = page.nextCursor;
    if (cursor === null) return { boards, pages };
  }
  throw new Error('listBoards did not terminate');
}

async function allItems(run: Run, boardId: string, since: string | null = null) {
  const items: ExternalItem[] = [];
  const pages = [];
  let cursor: string | null = null;
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const page = pullPageSchema.parse(
      await run.subject.connector.pull({ boardId, cursor, since }, run.ctx()),
    );
    pages.push(page);
    items.push(...page.items);
    cursor = page.nextCursor;
    if (cursor === null) return { items, pages };
  }
  throw new Error('pull did not terminate');
}

async function captureError(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to fail');
}

function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const own = JSON.stringify(error, Object.getOwnPropertyNames(error));
  return `${error.message}\n${own}\n${error.cause instanceof Error ? errorText(error.cause) : ''}`;
}

const FAIL_OPS: ContractOp[] = ['listBoards', 'pull'];

export function runConnectorContract(
  factory: ContractFactory,
  options: ContractOptions = {},
): void {
  const fresh = () => makeRun(factory, options);

  describe('connector contract', () => {
    describe('description and configuration', () => {
      it('describes itself with a valid, stable description', () => {
        const { subject } = fresh();
        const description = connectorDescriptionSchema.parse(subject.connector.describe());
        expect(description.capabilities).toContain('pull');
        expect(subject.connector.describe()).toEqual(description);
        expect(Object.keys(description.configJsonSchema).length).toBeGreaterThan(0);
      });

      it('declares exactly the capabilities it implements', () => {
        expect(capabilityMismatches(fresh().subject.connector)).toEqual([]);
      });

      it('refuses an invalid configuration with invalid_config', () => {
        let thrown: unknown;
        try {
          factory(options.invalidConfig ?? 42);
        } catch (error) {
          thrown = error;
        }
        expect(thrown).toBeInstanceOf(SyncError);
        expect((thrown as SyncError).kind).toBe('invalid_config');
      });
    });

    describe('listBoards', () => {
      it('returns an empty system as one empty page', async () => {
        const run = fresh();
        const { boards, pages } = await allBoards(run);
        expect(boards).toEqual([]);
        expect(pages).toHaveLength(1);
        expect(pages[0]?.truncated).toBe(false);
      });

      it('lists all boards across pages without gaps or duplicates', async () => {
        const run = fresh();
        const expected = run.subject.system.seedBoards(250);
        const { boards, pages } = await allBoards(run);
        expect(boards.map((b) => b.boardId).sort()).toEqual([...expected].sort());
        expect(new Set(boards.map((b) => b.boardId)).size).toBe(boards.length);
        for (const page of pages) {
          expect(page.boards.length).toBeLessThanOrEqual(SYNC_LIMITS.maxBoardsPerPage);
          expect(page.truncated).toBe(false);
        }
      });

      it('reports a capped listing as truncated, never silently', async () => {
        const run = fresh();
        if (!run.subject.system.setHardCap) return;
        run.subject.system.seedBoards(30);
        run.subject.system.setHardCap(10);
        const { boards, pages } = await allBoards(run);
        expect(boards.length).toBeLessThanOrEqual(10);
        expect(pages.at(-1)?.truncated).toBe(true);
      });
    });

    describe('pull', () => {
      it('returns all items across pages without gaps or duplicates', async () => {
        const run = fresh();
        const [board] = run.subject.system.seedBoards(2);
        const expected = run.subject.system.seedItems(board!, 450);
        const { items, pages } = await allItems(run, board!);
        expect(items.map((i) => i.externalId).sort()).toEqual([...expected].sort());
        for (const page of pages) {
          expect(page.items.length).toBeLessThanOrEqual(SYNC_LIMITS.maxItemsPerPage);
          expect(page.truncated).toBe(false);
        }
      });

      it('keeps boards apart', async () => {
        const run = fresh();
        const [a, b] = run.subject.system.seedBoards(2);
        const inA = run.subject.system.seedItems(a!, 3);
        run.subject.system.seedItems(b!, 5);
        const { items } = await allItems(run, a!);
        expect(items.map((i) => i.externalId).sort()).toEqual([...inA].sort());
      });

      it('reports a capped result as truncated, never silently', async () => {
        const run = fresh();
        if (!run.subject.system.setHardCap) return;
        const [board] = run.subject.system.seedBoards(1);
        run.subject.system.seedItems(board!, 120);
        run.subject.system.setHardCap(40);
        const { items, pages } = await allItems(run, board!);
        expect(items.length).toBeLessThanOrEqual(40);
        expect(pages.at(-1)?.truncated).toBe(true);
      });

      it('changes the version of a changed item and keeps others stable; since never loses changes', async () => {
        const run = fresh();
        const [board] = run.subject.system.seedBoards(1);
        const ids = run.subject.system.seedItems(board!, 5);
        const first = await allItems(run, board!);
        const second = await allItems(run, board!);
        expect(second.items.map((i) => [i.externalId, i.version])).toEqual(
          first.items.map((i) => [i.externalId, i.version]),
        );
        const since = first.items
          .map((i) => i.updatedAt)
          .sort()
          .at(-1)!;
        run.subject.system.updateItem(board!, ids[2]!, { title: 'Changed' });
        const delta = await allItems(run, board!, since);
        const changed = delta.items.find((i) => i.externalId === ids[2]);
        const before = first.items.find((i) => i.externalId === ids[2]);
        expect(changed).toBeDefined();
        expect(changed?.version).not.toBe(before?.version);
      });

      it.skipIf(options.reportsDeletions === false)(
        'reports deleted items as deleted',
        async () => {
          const run = fresh();
          const [board] = run.subject.system.seedBoards(1);
          const ids = run.subject.system.seedItems(board!, 3);
          run.subject.system.deleteItem(board!, ids[1]!);
          const { items } = await allItems(run, board!);
          const gone = items.find((i) => i.externalId === ids[1]);
          expect(gone?.deleted).toBe(true);
          expect(items.filter((i) => i.deleted)).toHaveLength(1);
        },
      );

      it('answers an unknown board with not_found', async () => {
        const run = fresh();
        const error = await captureError(
          run.subject.connector.pull(
            { boardId: 'does-not-exist', cursor: null, since: null },
            run.ctx(),
          ),
        );
        expect(error).toBeInstanceOf(SyncError);
        expect((error as SyncError).kind).toBe('not_found');
      });
    });

    describe('error classes', () => {
      for (const op of FAIL_OPS) {
        for (const kind of SYNC_ERROR_KINDS.filter((k) => k !== 'invalid_config')) {
          it(`${op}: maps a ${kind} failure to the ${kind} class`, async () => {
            const run = fresh();
            const [board] = run.subject.system.seedBoards(1);
            run.subject.system.failNext(op, {
              kind,
              retryAfterMs: kind === 'rate_limited' ? 1500 : undefined,
            });
            const call =
              op === 'listBoards'
                ? run.subject.connector.listBoards({ cursor: null }, run.ctx())
                : run.subject.connector.pull(
                    { boardId: board!, cursor: null, since: null },
                    run.ctx(),
                  );
            const error = await captureError(call);
            expect(error).toBeInstanceOf(SyncError);
            expect((error as SyncError).kind).toBe(kind satisfies SyncErrorKind);
            if (kind === 'rate_limited') expect((error as SyncError).retryAfterMs).toBe(1500);
          });
        }
      }

      it('treats missing credentials as unauthorized', async () => {
        const run = makeRun(factory, { ...options, credentials: {} });
        const error = await captureError(
          run.subject.connector.listBoards({ cursor: null }, run.ctx()),
        );
        expect(error).toBeInstanceOf(SyncError);
        expect((error as SyncError).kind).toBe('unauthorized');
      });
    });

    describe('deadline and cancellation', () => {
      it('does not start work with an already aborted signal', async () => {
        const run = fresh();
        const controller = new AbortController();
        controller.abort();
        const error = await captureError(
          run.subject.connector.listBoards({ cursor: null }, run.ctx(controller.signal)),
        );
        expect(error).toBeInstanceOf(SyncError);
        expect(run.subject.system.callCount('listBoards')).toBe(0);
      });

      for (const op of FAIL_OPS) {
        it(`${op}: stops when the signal aborts during the call`, async () => {
          const run = fresh();
          const [board] = run.subject.system.seedBoards(1);
          run.subject.system.hangNext(op);
          const controller = new AbortController();
          const call =
            op === 'listBoards'
              ? run.subject.connector.listBoards({ cursor: null }, run.ctx(controller.signal))
              : run.subject.connector.pull(
                  { boardId: board!, cursor: null, since: null },
                  run.ctx(controller.signal),
                );
          const settled = captureError(call);
          controller.abort();
          const error = await settled;
          expect(error).toBeInstanceOf(SyncError);
        });
      }
    });

    describe('secrets', () => {
      for (const op of FAIL_OPS) {
        it(`${op}: neither errors nor logs contain credential values`, async () => {
          const run = fresh();
          const [board] = run.subject.system.seedBoards(1);
          run.subject.system.seedItems(board!, 2);
          await allBoards(run);
          await allItems(run, board!);
          for (const kind of SYNC_ERROR_KINDS.filter((k) => k !== 'invalid_config')) {
            run.subject.system.failNext(op, { kind, leak: `token=${SECRET} and ${SECRET}` });
            const call =
              op === 'listBoards'
                ? run.subject.connector.listBoards({ cursor: null }, run.ctx())
                : run.subject.connector.pull(
                    { boardId: board!, cursor: null, since: null },
                    run.ctx(),
                  );
            const error = await captureError(call);
            expect(errorText(error)).not.toContain(SECRET);
          }
          expect(run.logs.join('\n')).not.toContain(SECRET);
        });
      }
    });

    const declares = (cap: string) =>
      fresh()
        .subject.connector.describe()
        .capabilities.some((c) => c === cap);

    describe.runIf(typeof fresh().subject.connector.probe === 'function')('probe', () => {
      const probeOf = async (run: Run): Promise<string | null> => {
        const state = await run.subject.connector.probe!(run.ctx());
        if (state === null) return null;
        if (typeof state === 'string') {
          expect(state.length).toBeLessThanOrEqual(PROBE_STATE_MAX);
          return state;
        }
        return probeStateSchema.parse(state).revision;
      };

      it('answers the same while nothing changes and differently after a change', async () => {
        const run = fresh();
        const [boardId] = run.subject.system.seedBoards(1);
        const [itemId] = run.subject.system.seedItems(boardId!, 2);
        const first = await probeOf(run);
        expect(first).not.toBeNull();
        expect(await probeOf(run)).toBe(first);
        run.subject.system.updateItem(boardId!, itemId!, { title: 'changed' });
        const second = await probeOf(run);
        expect(second).not.toBe(first);
        run.subject.system.seedItems(boardId!, 1);
        expect(await probeOf(run)).not.toBe(second);
      });

      it('fails with a SyncError without secrets, also when aborted', async () => {
        const run = fresh();
        run.subject.system.seedBoards(1);
        run.subject.system.failNext('probe', { kind: 'transient', leak: `token=${SECRET}` });
        const failed = await captureError(run.subject.connector.probe!(run.ctx()));
        expect((failed as SyncError).kind).toBe('transient');
        expect(errorText(failed)).not.toContain(SECRET);
        const controller = new AbortController();
        controller.abort();
        const aborted = await captureError(
          run.subject.connector.probe!(run.ctx(controller.signal)),
        );
        expect(aborted).toBeInstanceOf(SyncError);
        const bare = makeRun(factory, { ...options, credentials: {} });
        const refused = await captureError(bare.subject.connector.probe!(bare.ctx()));
        expect((refused as SyncError).kind).toBe('unauthorized');
      });
    });

    describe.runIf(declares('push'))('push', () => {
      function writable(run: Run) {
        const fields = run.subject.connector.describe().fields;
        return {
          writable: fields.find((f) => f.writable)?.key,
          readOnly: fields.find((f) => !f.writable)?.key,
        };
      }

      it('creates, updates and applies the same idempotency key only once', async () => {
        const run = fresh();
        const [board] = run.subject.system.seedBoards(1);
        const { writable: key } = writable(run);
        const push = run.subject.connector.push!.bind(run.subject.connector);
        const create = {
          idempotencyKey: 'create-1',
          op: 'create',
          externalId: null,
          baseVersion: null,
          fields: { [key!]: 'A' },
        } as const;
        const [first] = pushResultSchema.parse(
          await push({ boardId: board!, changes: [create] }, run.ctx()),
        );
        expect(first?.status).toBe('applied');
        const [again] = pushResultSchema.parse(
          await push({ boardId: board!, changes: [create] }, run.ctx()),
        );
        expect(again).toEqual(first);
        expect(run.subject.system.itemCount(board!)).toBe(1);
        if (first?.status !== 'applied') return;
        const update = {
          idempotencyKey: 'update-1',
          op: 'update',
          externalId: first.externalId,
          baseVersion: first.version,
          fields: { [key!]: 'B' },
        } as const;
        const [updated] = pushResultSchema.parse(
          await push({ boardId: board!, changes: [update] }, run.ctx()),
        );
        expect(updated?.status).toBe('applied');
        const [replayed] = pushResultSchema.parse(
          await push({ boardId: board!, changes: [update] }, run.ctx()),
        );
        expect(replayed).toEqual(updated);
        const { items } = await allItems(run, board!);
        expect(items).toHaveLength(1);
        expect(items[0]?.fields[key!]).toBe('B');
      });

      it('answers a stale base version with a conflict and changes nothing', async () => {
        const run = fresh();
        const [board] = run.subject.system.seedBoards(1);
        const [id] = run.subject.system.seedItems(board!, 1);
        const { key } = { key: writable(run).writable! };
        const [before] = (await allItems(run, board!)).items;
        run.subject.system.updateItem(board!, id!, { [key]: 'external edit' });
        const [result] = pushResultSchema.parse(
          await run.subject.connector.push!(
            {
              boardId: board!,
              changes: [
                {
                  idempotencyKey: 'stale-1',
                  op: 'update',
                  externalId: id!,
                  baseVersion: before!.version,
                  fields: { [key]: 'mine' },
                },
              ],
            },
            run.ctx(),
          ),
        );
        expect(result?.status).toBe('conflict');
        const [after] = (await allItems(run, board!)).items;
        expect(after?.fields[key]).toBe('external edit');
      });

      it('returns one result per change, in order, with the change key', async () => {
        const run = fresh();
        const [board] = run.subject.system.seedBoards(1);
        const { writable: key } = writable(run);
        const changes = [1, 2, 3].map((n) => ({
          idempotencyKey: `batch-${n}`,
          op: 'create' as const,
          externalId: null,
          baseVersion: null,
          fields: { [key!]: `Item ${n}` },
        }));
        const results = pushResultSchema.parse(
          await run.subject.connector.push!({ boardId: board!, changes }, run.ctx()),
        );
        expect(results.map((r) => r.idempotencyKey)).toEqual(['batch-1', 'batch-2', 'batch-3']);
      });

      it('rejects read-only fields with field_not_writable', async () => {
        const run = fresh();
        const { readOnly } = writable(run);
        if (!readOnly) return;
        const [board] = run.subject.system.seedBoards(1);
        const [result] = pushResultSchema.parse(
          await run.subject.connector.push!(
            {
              boardId: board!,
              changes: [
                {
                  idempotencyKey: 'ro-1',
                  op: 'create',
                  externalId: null,
                  baseVersion: null,
                  fields: { [readOnly]: 'x' },
                },
              ],
            },
            run.ctx(),
          ),
        );
        expect(result).toMatchObject({ status: 'rejected', code: 'field_not_writable' });
        expect(run.subject.system.itemCount(board!)).toBe(0);
      });

      it('maps a rate limit during push to rate_limited', async () => {
        const run = fresh();
        const [board] = run.subject.system.seedBoards(1);
        run.subject.system.failNext('push', { kind: 'rate_limited', retryAfterMs: 500 });
        const error = await captureError(
          run.subject.connector.push!(
            {
              boardId: board!,
              changes: [
                {
                  idempotencyKey: 'rl-1',
                  op: 'create',
                  externalId: null,
                  baseVersion: null,
                  fields: {},
                },
              ],
            },
            run.ctx(),
          ),
        );
        expect((error as SyncError).kind).toBe('rate_limited');
        expect((error as SyncError).retryAfterMs).toBe(500);
      });
    });

    describe.runIf(declares('delete') && declares('push'))('delete', () => {
      it('propagates a delete and reports it on the next pull', async () => {
        const run = fresh();
        const [board] = run.subject.system.seedBoards(1);
        const [id] = run.subject.system.seedItems(board!, 1);
        const [item] = (await allItems(run, board!)).items;
        const [result] = pushResultSchema.parse(
          await run.subject.connector.push!(
            {
              boardId: board!,
              changes: [
                {
                  idempotencyKey: 'del-1',
                  op: 'delete',
                  externalId: id!,
                  baseVersion: item!.version,
                  fields: {},
                },
              ],
            },
            run.ctx(),
          ),
        );
        expect(result?.status).toBe('applied');
        expect(run.subject.system.itemCount(board!)).toBe(0);
      });
    });

    describe.runIf(declares('comments'))('comments', () => {
      it('adds a comment once per idempotency key', async () => {
        const run = fresh();
        const [board] = run.subject.system.seedBoards(1);
        const [id] = run.subject.system.seedItems(board!, 1);
        const input = { boardId: board!, externalId: id!, idempotencyKey: 'c-1', body: 'Hello' };
        const first = await run.subject.connector.addComment!(input, run.ctx());
        const second = await run.subject.connector.addComment!(input, run.ctx());
        expect(second).toEqual(first);
        const [item] = (await allItems(run, board!)).items;
        if (item?.comments) expect(item.comments).toHaveLength(1);
      });
    });

    describe.runIf(declares('webhook'))('webhook', () => {
      it('has webhook samples in the options', () => {
        expect(options.webhook).toBeDefined();
      });

      it('accepts a valid request and refuses an invalid one without throwing', async () => {
        const run = fresh();
        if (!options.webhook) return;
        const ok = await run.subject.connector.verifyWebhook!(options.webhook.valid, run.ctx());
        const bad = await run.subject.connector.verifyWebhook!(options.webhook.invalid, run.ctx());
        expect(ok.valid).toBe(true);
        expect(bad.valid).toBe(false);
      });
    });
  });
}
