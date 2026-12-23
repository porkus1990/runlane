/**
 * Example sync connector for a fictional board service ("Example Board") with a small JSON API at `baseUrl`.
 * Copy it as a starting point: replace the paths and the mapping, keep the rules below.
 *
 *  - Every request goes through `ctx.fetch` (the server runs it); there is no other network access.
 *  - Credentials come only from `ctx.credentials` and must never appear in errors or logs.
 *  - Throw only `SyncError`, class chosen from the HTTP status (`classifyHttpStatus`).
 *  - Never drop data silently: report a cut-off result as `truncated`.
 */
import { z } from 'zod';
import {
  SyncError,
  boardPageSchema,
  classifyHttpStatus,
  defineConnector,
  parseRetryAfterMs,
  pullPageSchema,
  pushResultSchema,
  scrubSecrets,
  addCommentResultSchema,
  type Connector,
  type ConnectorContext,
} from '@runlane/plugin-sdk';

export const exampleConfigSchema = z.strictObject({
  /** Base URL of the service, without trailing slash. */
  baseUrl: z.url({ protocol: /^https$/ }).default('https://boards.example.invalid/api'),
  pageSize: z.number().int().min(1).max(200).default(50),
});
export type ExampleConfig = z.infer<typeof exampleConfigSchema>;

/** Fields of the fictional system; `created_by` is read-only. */
const FIELDS = [
  { key: 'title', label: 'Title', type: 'string', writable: true },
  { key: 'text', label: 'Text', type: 'text', writable: true },
  { key: 'status', label: 'Status', type: 'string', writable: true },
  { key: 'created_by', label: 'Created by', type: 'string', writable: false },
] as const;

export function createExampleConnector(rawConfig: unknown): Connector {
  const parsed = exampleConfigSchema.safeParse(rawConfig);
  if (!parsed.success) throw new SyncError('invalid_config', 'Configuration is invalid.');
  const config = parsed.data;

  async function request(
    ctx: ConnectorContext,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<unknown> {
    if (ctx.signal.aborted) throw new SyncError('transient', 'Request aborted.');
    const token = ctx.credentials['token'];
    if (typeof token !== 'string') throw new SyncError('unauthorized', 'Credentials are missing.');
    let response: Response;
    try {
      response = await ctx.fetch(`${config.baseUrl}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: ctx.signal,
      });
    } catch {
      throw new SyncError('transient', ctx.signal.aborted ? 'Request aborted.' : 'Network error.');
    }
    const text = await response.text();
    if (!response.ok) {
      const kind = classifyHttpStatus(response.status);
      const message = scrubSecrets(
        `Request failed (${kind}, HTTP ${response.status}): ${text.slice(0, 200)}`,
        ctx.credentials,
      );
      throw new SyncError(kind, message, {
        retryAfterMs: parseRetryAfterMs(response.headers.get('retry-after')),
      });
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new SyncError('permanent', 'The service answered with invalid JSON.');
    }
  }

  const query = (params: Record<string, string | null>) => {
    const search = new URLSearchParams({ limit: String(config.pageSize) });
    for (const [key, value] of Object.entries(params)) if (value !== null) search.set(key, value);
    return `?${search.toString()}`;
  };
  const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
    const result = schema.safeParse(value);
    if (!result.success) throw new SyncError('permanent', 'The service answered unexpectedly.');
    return result.data;
  };
  const board = (id: string) => `/boards/${encodeURIComponent(id)}`;

  return {
    describe() {
      return {
        name: 'example-board',
        version: '0.1.0',
        title: 'Example Board',
        capabilities: ['pull', 'push', 'comments'],
        configJsonSchema: z.toJSONSchema(exampleConfigSchema) as Record<string, unknown>,
        fields: FIELDS.map((f) => ({ ...f })),
      };
    },

    async listBoards(input, ctx) {
      const data = await request(ctx, 'GET', `/boards${query({ cursor: input.cursor })}`);
      ctx.logger.debug('listBoards', { ok: true });
      return parse(boardPageSchema, data);
    },

    async pull(input, ctx) {
      const path = `${board(input.boardId)}/items${query({ cursor: input.cursor, since: input.since })}`;
      return parse(pullPageSchema, await request(ctx, 'GET', path));
    },

    async push(input, ctx) {
      const data = await request(ctx, 'POST', `${board(input.boardId)}/changes`, {
        changes: input.changes,
      });
      return parse(pushResultSchema, data);
    },

    async addComment(input, ctx) {
      const path = `${board(input.boardId)}/items/${encodeURIComponent(input.externalId)}/comments`;
      const data = await request(ctx, 'POST', path, {
        idempotencyKey: input.idempotencyKey,
        body: input.body,
      });
      return parse(addCommentResultSchema, data);
    },
  };
}

export const exampleConnector = defineConnector({
  configSchema: exampleConfigSchema,
  create: createExampleConnector,
});
