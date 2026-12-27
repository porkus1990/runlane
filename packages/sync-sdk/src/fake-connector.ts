import { createHash, createHmac } from 'node:crypto';
import { z } from 'zod';
import type { Connector, ConnectorContext, ConnectorFactory } from './connector.ts';
import { SyncError, scrubSecrets } from './errors.ts';
import { SYNC_LIMITS } from './limits.ts';
import { FAKE_FIELDS, type FakeSystem } from './fake-system.ts';
import type { ContractOp, InjectedFailure } from './contract-system.ts';
import type { BoardPage, ConnectorDescription, ExternalItem, PullPage } from './schemas.ts';

export const fakeConfigSchema = z.strictObject({
  pageSize: z.number().int().min(1).max(SYNC_LIMITS.maxItemsPerPage).default(50),
});
export type FakeConfig = z.infer<typeof fakeConfigSchema>;

function failWith(failure: InjectedFailure, ctx: ConnectorContext): never {
  // The "upstream response" may echo secrets; the error message never carries them.
  const upstream = failure.leak ? `upstream said: ${failure.leak}` : 'upstream failure';
  const message = scrubSecrets(`Request failed (${failure.kind}): ${upstream}`, ctx.credentials);
  throw new SyncError(failure.kind, message, { retryAfterMs: failure.retryAfterMs });
}

function checkCredentials(ctx: ConnectorContext): void {
  if (typeof ctx.credentials['token'] !== 'string')
    throw new SyncError('unauthorized', 'Credentials are missing.');
}

/** Reference connector over the fake system; conformance tests and engine tests build on it. */
export function createFakeConnector(system: FakeSystem, rawConfig: unknown = {}): Connector {
  const parsed = fakeConfigSchema.safeParse(rawConfig);
  if (!parsed.success) throw new SyncError('invalid_config', 'Configuration is invalid.');
  const config = parsed.data;

  async function enter(op: ContractOp, ctx: ConnectorContext): Promise<void> {
    if (ctx.signal.aborted) throw new SyncError('transient', 'Request aborted.');
    checkCredentials(ctx);
    const failure = await system.enter(op, ctx.signal);
    if (failure) failWith(failure, ctx);
  }

  function page<T>(
    all: T[],
    cursor: string | null,
  ): { slice: T[]; next: string | null; truncated: boolean } {
    const limited = system.hardCap === null ? all : all.slice(0, system.hardCap);
    const offset = cursor === null ? 0 : Number(cursor);
    if (!Number.isInteger(offset) || offset < 0)
      throw new SyncError('permanent', 'Cursor is invalid.');
    const slice = limited.slice(offset, offset + config.pageSize);
    const end = offset + slice.length;
    const more = end < limited.length;
    return {
      slice,
      next: more ? String(end) : null,
      truncated: !more && limited.length < all.length,
    };
  }

  return {
    describe(): ConnectorDescription {
      return {
        name: 'fake',
        version: '1.0.0',
        title: 'Fake system',
        capabilities: ['pull', 'push', 'comments', 'webhook', 'delete'],
        configJsonSchema: z.toJSONSchema(fakeConfigSchema) as Record<string, unknown>,
        fields: FAKE_FIELDS.map((f) => ({ ...f })),
      };
    },

    async listBoards(input, ctx): Promise<BoardPage> {
      await enter('listBoards', ctx);
      const all = [...system.boards.values()];
      const { slice, next, truncated } = page(all, input.cursor);
      ctx.logger.debug('listBoards', { returned: slice.length });
      return {
        boards: slice.map((b) => ({
          boardId: b.boardId,
          name: b.name,
          updatedAt: b.updatedAt,
          columns: b.columns,
        })),
        nextCursor: next,
        truncated,
      };
    },

    async pull(input, ctx): Promise<PullPage> {
      await enter('pull', ctx);
      const board = system.mustBoard(input.boardId);
      const all = [...board.items.values()].filter(
        (i) => input.since === null || i.updatedAt > input.since,
      );
      const { slice, next, truncated } = page(all, input.cursor);
      ctx.logger.debug('pull', { returned: slice.length });
      const items: ExternalItem[] = slice.map((i) => ({
        externalId: i.externalId,
        version: String(i.version),
        updatedAt: i.updatedAt,
        fields: { ...i.fields },
        comments: i.comments.map((c) => ({
          externalId: c.id,
          author: null,
          body: c.body,
          createdAt: c.createdAt,
        })),
        ...(i.deleted ? { deleted: true } : {}),
      }));
      return { items, nextCursor: next, truncated };
    },

    async probe(ctx) {
      await enter('probe', ctx);
      const state = [...system.boards.values()].map((b) => [
        b.boardId,
        b.name,
        [...b.items.values()].map((i) => [i.externalId, i.version, i.comments.length, i.deleted]),
      ]);
      return createHash('sha256').update(JSON.stringify(state)).digest('hex');
    },

    async push(input, ctx) {
      await enter('push', ctx);
      system.mustBoard(input.boardId);
      return input.changes.map((c) => system.applyChange(input.boardId, c));
    },

    async addComment(input, ctx) {
      await enter('addComment', ctx);
      return {
        commentId: system.addComment(
          input.boardId,
          input.externalId,
          input.idempotencyKey,
          input.body,
        ),
      };
    },

    async verifyWebhook(request) {
      const given = request.headers['x-fake-signature'];
      // With a secret (SY-5) the signature is the HMAC-SHA256 of the raw body, like real systems do.
      const valid =
        request.secret === undefined
          ? given === 'ok' && request.body.startsWith('{"fake":')
          : given === createHmac('sha256', request.secret).update(request.body).digest('hex');
      const deliveryId = request.headers['x-fake-delivery'];
      return { valid, ...(valid && deliveryId ? { deliveryId } : {}) };
    },
  };
}

export const fakeConnectorFactory = (system: FakeSystem): ConnectorFactory<FakeConfig> => ({
  configSchema: fakeConfigSchema,
  create: (config) => createFakeConnector(system, config),
});

/** Webhook samples the fake accepts and rejects (for `runConnectorContract` options). */
export const FAKE_WEBHOOK_SAMPLES = {
  valid: { headers: { 'x-fake-signature': 'ok' }, body: '{"fake":true}' },
  invalid: { headers: { 'x-fake-signature': 'bad' }, body: '{"fake":true}' },
} as const;
