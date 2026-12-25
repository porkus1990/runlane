/**
 * The board's mutations against a real query cache. `useMutation` hands back its options, so that
 * each step (optimistic patch, refusal, retry) can be run by itself.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { QueryClient, type QueryKey } from '@tanstack/react-query';
import { ApiRequestError } from '../lib/api.ts';
import {
  boardQuery,
  cardQuery,
  projectsQuery,
  useAddComment,
  useColumnChange,
  useCreateCard,
  useCreateProject,
  useMoveCard,
  useUpdateAgentConfig,
  useUpdateCard,
  waitingQuery,
} from './api.ts';

const holder = vi.hoisted(() => ({ client: null as unknown }));

vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useMutation: (options: unknown) => options,
  useQueryClient: () => holder.client,
}));

interface Options {
  mutationFn: (input?: unknown) => Promise<unknown>;
  onMutate: (input: unknown) => unknown;
  onError: (error: unknown, input: unknown, context: unknown) => void;
  onSettled: () => Promise<unknown>;
  onSuccess: (result: unknown) => Promise<unknown>;
  retry: (count: number, error: unknown) => boolean;
  retryDelay: (attempt: number) => number;
}
const options = (hook: unknown) => hook as Options;

let client: QueryClient;
let requests: { url: string; method: string; body: unknown }[];
let answers: unknown[];
let invalidated: QueryKey[];

beforeEach(() => {
  client = new QueryClient();
  holder.client = client;
  requests = [];
  answers = [];
  invalidated = [];
  const invalidate = client.invalidateQueries.bind(client);
  vi.spyOn(client, 'invalidateQueries').mockImplementation((filters) => {
    invalidated.push(filters!.queryKey!);
    return invalidate(filters);
  });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push({
      url,
      method: init.method!,
      body: init.body ? JSON.parse(init.body as string) : undefined,
    });
    return new Response(JSON.stringify(answers.shift() ?? {}), { status: 200 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  client.clear();
});

const run = (query: { queryFn?: unknown }) =>
  (query.queryFn as (context: { signal?: AbortSignal }) => Promise<unknown>)({});

const boardCard = (id: string, over: object = {}) => ({
  id,
  ref: id.toUpperCase(),
  title: id,
  column_id: 'c1',
  position: 'a0',
  ...over,
});
const column = (id: string) => ({ id });
const board = () => ({
  columns: [column('c1'), column('c2'), column('c3')],
  cards: [boardCard('x-1'), boardCard('x-2')],
});
const boardData = () => client.getQueryData<ReturnType<typeof board>>(boardQuery('x').queryKey)!;
const detail = () =>
  client.getQueryData<{ card: { title: string }; comments: { id: string }[] }>(
    cardQuery('X-1').queryKey,
  )!;
const fill = () => {
  client.setQueryData(boardQuery('x').queryKey, board() as never);
  client.setQueryData(cardQuery('X-1').queryKey, {
    card: boardCard('x-1'),
    comments: [],
  } as never);
};

describe('queries', () => {
  test('a board is read page by page', async () => {
    answers = [
      { columns: [], cards: [{ id: '1' }], next: 1 },
      { cards: [{ id: '2' }], next: null },
    ];
    await expect(run(boardQuery('a b'))).resolves.toMatchObject({
      columns: [],
      cards: [{ id: '1' }, { id: '2' }],
    });
    expect(requests.map((r) => r.url)).toEqual([
      '/api/projects/a%20b/board?view=compact&limit=1000&offset=0',
      '/api/projects/a%20b/board?view=compact&limit=1000&offset=1',
    ]);
  });

  test('a board that changed between two pages is refused', async () => {
    answers = [{ cards: [{ id: '1' }], next: 1 }, { cards: [{ id: '1' }] }];
    await expect(run(boardQuery('x'))).rejects.toThrow('changed during pagination');
  });

  test('projects, waiting cards and one card are asked at their addresses', async () => {
    answers = [{ projects: [{ slug: 'x' }] }, { cards: [] }, { card: {} }];
    expect(await run(projectsQuery)).toEqual([{ slug: 'x' }]);
    await run(waitingQuery);
    await run(cardQuery('x-1'));
    expect(requests[1]!.url).toContain('/api/cards?role=waiting');
    expect(requests[2]!.url).toBe('/api/cards/x-1');
    expect(cardQuery('x-1').queryKey).toEqual(['card', 'X-1']);
  });
});

describe('changing a card', () => {
  test('shows the new value at once and takes it back when refused', () => {
    fill();
    const update = options(useUpdateCard('X-1'));
    const before = update.onMutate({ title: 'neu', expected: { title: 'x-1' } });
    expect(boardData().cards.map((c) => c.title)).toEqual(['neu', 'x-2']);
    expect(detail().card.title).toBe('neu');
    update.onError(new Error(), {}, before);
    expect(boardData().cards[0]!.title).toBe('x-1');
    expect(detail().card.title).toBe('x-1');
  });

  test('without a cached card there is nothing to take back', () => {
    const update = options(useUpdateCard('X-1'));
    expect(update.onMutate({ title: 'neu' })).toBeUndefined();
    update.onError(new Error(), {}, undefined);
    expect(client.getQueryData(cardQuery('X-1').queryKey)).toBeUndefined();
    expect(client.getQueryData(boardQuery('x').queryKey)).toBeUndefined();
  });

  test('retries only a lost connection, and not forever', () => {
    for (const hook of [useUpdateCard('X-1'), useUpdateAgentConfig('X-1')]) {
      const { retry } = options(hook);
      const offline = new ApiRequestError(0, 'common.network');
      expect(retry(0, offline)).toBe(true);
      expect(retry(3, offline)).toBe(false);
      expect(retry(0, new ApiRequestError(409, 'cards.conflict'))).toBe(false);
      expect(retry(0, new Error())).toBe(false);
    }
  });

  test('sends the change and reloads what shows the card', async () => {
    const update = options(useUpdateCard('X-1'));
    await update.mutationFn({ title: 'neu' });
    await update.onSettled();
    const config = options(useUpdateAgentConfig('X-1'));
    await config.mutationFn({ model: 'm' });
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      'PATCH /api/cards/X-1',
      'PATCH /api/cards/X-1/agent-config',
    ]);
    invalidated = [];
    await config.onSettled();
    expect(invalidated).toContainEqual(['runs', 'card', 'X-1']);
    expect(invalidated).toContainEqual(['board']);
  });
});

describe('creating and moving', () => {
  test('a new project reloads the list, a new card the board', async () => {
    const project = options(useCreateProject());
    await project.mutationFn({ name: 'N' });
    await project.onSuccess(undefined);
    const create = options(useCreateCard('x'));
    await create.mutationFn({ title: 'T' });
    await create.onSettled();
    expect(requests.map((r) => r.url)).toEqual(['/api/projects', '/api/projects/x/cards']);
    expect(invalidated).toContainEqual(projectsQuery.queryKey);
  });

  test('a moved card is at its new place before the server answers', async () => {
    fill();
    const move = options(useMoveCard('x'));
    const input = {
      card: boardCard('x-1'),
      target: { column_id: 'c2', after_id: null, before_id: null },
    };
    move.onMutate(input);
    expect(boardData().cards.find((c) => c.id === 'x-1')!.column_id).toBe('c2');
    await move.mutationFn(input);
    await move.onSettled();
    expect(requests[0]).toMatchObject({ url: '/api/cards/X-1/move', method: 'POST' });
  });

  test('moving on a board that was never loaded creates none', () => {
    options(useMoveCard('x')).onMutate({ card: boardCard('x-1'), target: { column_id: 'c2' } });
    expect(client.getQueryData(boardQuery('x').queryKey)).toBeUndefined();
  });
});

describe('columns', () => {
  const order = () => boardData().columns.map((c) => c.id);
  const change = () => options(useColumnChange('x'));
  const move = async (id: string, after_id: string | null, before_id: string | null) => {
    fill();
    await change().onMutate({ type: 'move', id, after_id, before_id });
    return order();
  };

  test('a moved column takes its place between the neighbours', async () => {
    expect(await move('c1', 'c3', null)).toEqual(['c2', 'c3', 'c1']);
    expect(await move('c3', null, 'c1')).toEqual(['c3', 'c1', 'c2']);
    expect(await move('c1', null, null)).toEqual(['c2', 'c3', 'c1']);
  });

  test('an unknown column or another change leaves the order alone', async () => {
    expect(await move('nope', 'c1', null)).toEqual(['c1', 'c2', 'c3']);
    await change().onMutate({ type: 'delete', id: 'c1', move_to: null });
    expect(order()).toEqual(['c1', 'c2', 'c3']);
  });

  test('each change has its own request', async () => {
    const { mutationFn, onSettled } = change();
    await mutationFn({ type: 'create', input: { name: 'N' } });
    await mutationFn({ type: 'update', id: 'c1', patch: { name: 'M' } });
    await mutationFn({ type: 'move', id: 'c1', after_id: 'c2', before_id: null });
    await mutationFn({ type: 'delete', id: 'c1', move_to: 'c2' });
    await mutationFn({ type: 'delete', id: 'c2', move_to: null });
    await onSettled();
    expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
      'POST /api/projects/x/columns',
      'PATCH /api/columns/c1',
      'POST /api/columns/c1/move',
      'DELETE /api/columns/c1?move_to=c2',
      'DELETE /api/columns/c2',
    ]);
    expect(requests[2]!.body).toEqual({ after_id: 'c2', before_id: null });
  });
});

describe('commenting', () => {
  test('retries a lost connection twice, a bit later each time', () => {
    const { retry, retryDelay } = options(useAddComment('X-1'));
    const offline = new ApiRequestError(0, 'common.network');
    expect([retry(1, offline), retry(2, offline)]).toEqual([true, false]);
    expect([retryDelay(0), retryDelay(1)]).toEqual([500, 1000]);
  });

  test('a confirmed comment is shown once, even if reported twice', async () => {
    fill();
    const add = options(useAddComment('X-1'));
    await add.onSuccess({ comment: { id: 'k1' } });
    await add.onSuccess({ comment: { id: 'k1' } });
    expect(detail().comments).toEqual([{ id: 'k1' }]);
  });
});
