/**
 * Test double of the fictional "Example Board" service for `connector.test.ts`: a tiny HTTP API (as a `fetch`
 * function) on top of the in-memory system of the sync SDK, which also implements the control handle the
 * conformance tests need. For a real service, build the same thing from recorded or hand-written responses.
 */
import { FakeSystem, SyncError, type InjectedFailure, type ContractOp } from '@runlane/plugin-sdk';

const STATUS: Record<InjectedFailure['kind'], number> = {
  rate_limited: 429,
  unauthorized: 401,
  not_found: 404,
  invalid_config: 400,
  transient: 503,
  permanent: 422,
};

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

export class ExampleSystem extends FakeSystem {
  /** The service as `fetch`; checks the token like the real service would. */
  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    );
    const signal = init?.signal ?? new AbortController().signal;
    if (
      init?.headers &&
      new Headers(init.headers).get('authorization')?.startsWith('Bearer ') !== true
    ) {
      return json(401, { error: 'missing token' });
    }
    const route =
      /^\/api\/boards(?:\/([^/]+)(?:\/(items|changes)(?:\/([^/]+)\/comments)?)?)?$/.exec(
        url.pathname,
      );
    if (!route) return json(404, { error: 'no such route' });
    const [, boardId, kind, itemId] = route;
    const op: ContractOp = !boardId
      ? 'listBoards'
      : kind === 'items'
        ? 'pull'
        : itemId
          ? 'addComment'
          : 'push';
    try {
      const failure = await this.enter(op, signal);
      if (failure) {
        const headers: Record<string, string> = failure.retryAfterMs
          ? { 'retry-after': String(failure.retryAfterMs / 1000) }
          : {};
        return json(STATUS[failure.kind], { error: failure.leak ?? 'failure' }, headers);
      }
      const limit = Number(url.searchParams.get('limit') ?? 50);
      if (!boardId) {
        const all = [...this.boards.values()].map(({ boardId: id, name, updatedAt, columns }) => ({
          boardId: id,
          name,
          updatedAt,
          columns,
        }));
        const { slice, nextCursor, truncated } = this.page(
          all,
          url.searchParams.get('cursor'),
          limit,
        );
        return json(200, { boards: slice, nextCursor, truncated });
      }
      const board = this.mustBoard(boardId);
      const sent = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (kind === 'items' && !itemId) {
        const since = url.searchParams.get('since');
        const all = [...board.items.values()]
          .filter((i) => since === null || i.updatedAt > since)
          .map((i) => ({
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
        const { slice, nextCursor, truncated } = this.page(
          all,
          url.searchParams.get('cursor'),
          limit,
        );
        return json(200, { items: slice, nextCursor, truncated });
      }
      if (kind === 'changes' && !itemId) {
        const changes = sent['changes'] as Parameters<FakeSystem['applyChange']>[1][];
        return json(
          200,
          changes.map((c) => this.applyChange(boardId, c)),
        );
      }
      const commentId = this.addComment(
        boardId,
        itemId!,
        String(sent['idempotencyKey']),
        String(sent['body']),
      );
      return json(200, { commentId });
    } catch (error) {
      if (error instanceof SyncError && error.kind === 'not_found')
        return json(404, { error: 'not found' });
      // A hang that ends with the abort of the caller: like a real aborted request.
      if (signal.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
      throw error;
    }
  };

  /** Offset paging with the system's hard cap, like a search endpoint that stops at N hits. */
  private page<T>(all: T[], cursor: string | null, limit: number) {
    const capped = this.hardCap === null ? all : all.slice(0, this.hardCap);
    const offset = cursor === null ? 0 : Number(cursor);
    const slice = capped.slice(offset, offset + limit);
    const end = offset + slice.length;
    const more = end < capped.length;
    return {
      slice,
      nextCursor: more ? String(end) : null,
      truncated: !more && capped.length < all.length,
    };
  }
}
