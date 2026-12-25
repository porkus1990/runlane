/** Which cards need the owner, and how the badge copes with an older server. */
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { WorkCard } from '@runlane/shared/workspace';
import { inboxCountQuery, inboxQuery, needsYou, splitWork } from './inbox.ts';

const card = (over: object = {}) =>
  ({
    id: 'c',
    project_id: 'p',
    ref: 'P-1',
    title: 't',
    role: 'todo',
    status: null,
    pending: false,
    ...over,
  }) as unknown as WorkCard;

afterEach(() => vi.unstubAllGlobals());

describe('needsYou', () => {
  test.each([
    [{ attention_kind: 'waiting', status: 'failed' }, null],
    [{ attention_kind: 'question' }, 'question'],
    [{ attention_kind: 'delivery' }, 'gmailDelivery'],
    [{ attention_kind: 'start', status: 'queued' }, 'startBlocked'],
    [{ attention_kind: 'start' }, 'unstarted'],
    [{ role: 'blocked' }, null],
    [{ role: 'waiting' }, null],
    [{ status: 'queued', queueReason: 'runner_busy' }, null],
    [{ status: 'queued', queueReason: 'runner_offline' }, 'startBlocked'],
    [{ status: 'needs_input' }, 'question'],
    [{ status: 'failed' }, 'failed'],
    [{ status: 'failed', unfinished: true }, 'unfinished'],
    [{ attention_kind: 'failed', unfinished: true }, 'unfinished'],
    [{ role: 'done', status: 'failed' }, null],
  ])('%o gives %s', (over, reason) => {
    expect(needsYou(card(over))).toBe(reason);
  });
});

describe('splitWork', () => {
  test('counts decisions, lists parked cards and groups by project', () => {
    const work = splitWork([
      card({ id: 'a', status: 'needs_input' }),
      card({ id: 'b', role: 'waiting' }),
      card({ id: 'd', role: 'blocked', status: 'running' }),
      card({ id: 'e', project_id: 'q', status: 'queued' }),
    ]);
    expect(work).toMatchObject({ count: 1, waitingCount: 1, queued: true });
    expect(work.waiting.map((c) => c.id)).toEqual(['b']);
    expect(work.byProject.get('p')).toHaveLength(3);
    expect(work.byId.get('e')!.project_id).toBe('q');
  });

  test('takes the list and total of a newer server', () => {
    expect(splitWork([], [card()], 40)).toMatchObject({ waitingCount: 40, queued: false });
  });
});

describe('queries', () => {
  const serve = (...bodies: object[]) => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify(bodies.shift()));
    });
    return urls;
  };
  const run = (query: { queryFn?: unknown }) =>
    (query.queryFn as (context: object) => Promise<unknown>)({
      signal: new AbortController().signal,
    });
  const row = ['a', 'p', 'P-1', 'T', 'todo', 'needs_input'];

  test('the inbox reads compact rows as well as plain cards', async () => {
    serve({ rows: [row], waiting: [row], waiting_count: 3 }, { cards: [card()] });
    expect(await run(inboxQuery)).toMatchObject({ count: 1, waitingCount: 3 });
    expect(await run(inboxQuery)).toMatchObject({ count: 0, waitingCount: 0 });
  });

  test('the badge takes the count of a newer server', async () => {
    const urls = serve({ count: 4, queued: true, waiting_count: 9 });
    expect(await run(inboxCountQuery)).toEqual({ count: 4, queued: true });
    expect(urls).toHaveLength(1);
  });

  test.each([[{ count: 9, queued: false }], [{ cards: [] }]])(
    'the badge of an older server (%o) is counted from the list',
    async (counts) => {
      const urls = serve(counts, { cards: [card({ status: 'needs_input' })] });
      expect(await run(inboxCountQuery)).toEqual({ count: 1, queued: false });
      expect(urls[1]).toBe('/api/workspace?view=overview');
    },
  );
});
