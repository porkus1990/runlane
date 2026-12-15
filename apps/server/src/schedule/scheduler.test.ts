/** Cards, jobs and time: the clock is faked, the server is real. */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Card, Column } from '@werkbank/shared';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { checkSchedule, latestRun, nextRuns } from './cron.ts';
import { SCHEDULE_JOB, scheduler } from './scheduler.ts';

let app: FastifyInstance;
let cookies: Record<string, string>;
let columns: Column[];

const at = (iso: string) => vi.setSystemTime(new Date(iso));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at('2026-12-12T09:00:00Z');
  app = await createTestApp({ WERKBANK_SESSION_HOURS: '720' });
  await app.ready();
  cookies = await loginOwner(app);
  columns = (await api('POST', '/api/projects', { slug: 'demo', name: 'Demo' })).columns;
});

afterEach(async () => {
  await app.close();
  vi.useRealTimers();
});

async function api(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object, status = 0) {
  const response = await app.inject({ method, url, cookies, ...(payload ? { payload } : {}) });
  if (status) expect(response.statusCode, response.body).toBe(status);
  else expect(response.statusCode, response.body).toBeLessThan(300);
  return response.json();
}

const column = (name: string) => columns.find((c) => c.name === name)!.id;
const columnOf = (id: string) =>
  columns.find((c) => c.id === app.ctx.repos.cards.get(id)!.column_id)!.name;
const cards = () => app.ctx.repos.cards.search({}).sort((a, b) => a.number - b.number);
const jobs = () => app.ctx.repos.jobs.listByType(SCHEDULE_JOB);
const triggers = () => app.ctx.repos.jobs.listByType('card.entered');
const comments = (id: string) => app.ctx.repos.cardComments.listByCard(id).map((c) => c.body);
const tick = async (iso: string) => {
  at(iso);
  scheduler(app.ctx).tick();
  // Card events are handled in microtasks.
  await new Promise((resolve) => setImmediate(resolve));
};

async function create(patch: object, name = 'Bereit'): Promise<Card> {
  const { card } = await api('POST', '/api/projects/demo/cards', {
    column_id: column(name),
    title: 'Bericht',
    body: 'Schreib den Bericht.',
    kind: 'research',
    ...patch,
  });
  await new Promise((resolve) => setImmediate(resolve));
  return card;
}

/** Mondays 8:00 Berlin; 12.12.2026 is a Saturday. */
const weekly = { cron: '0 8 * * 1', tz: 'Europe/Berlin', until: null };

describe('one-off', () => {
  test('at its time the card moves to the execution column and starts once', async () => {
    const card = await create({ schedule: { at: '2026-12-14T08:00:00+01:00' } });
    expect(jobs()).toMatchObject([{ run_at: '2026-12-14T07:00:00.000Z' }]);

    await tick('2026-12-14T06:59:00Z');
    expect(columnOf(card.id)).toBe('Bereit');
    await tick('2026-12-14T07:00:01Z');
    expect(columnOf(card.id)).toBe('Umsetzung');
    expect(app.ctx.repos.cards.get(card.id)!.schedule).toBeNull();
    expect(jobs()).toEqual([]);
    expect(app.ctx.repos.runs.listByCard(card.id)).toHaveLength(1);
  });

  test('a scheduled card does not start by being in the execution column', async () => {
    const card = await create({ schedule: { at: '2026-12-13T10:00:00Z' } }, 'Umsetzung');
    expect(app.ctx.repos.runs.listByCard(card.id)).toEqual([]);
    expect(triggers()).toEqual([]);
    await tick('2026-12-13T10:00:30Z');
    expect(triggers()).toHaveLength(1);
    expect(app.ctx.repos.cards.get(card.id)!.schedule).toBeNull();
  });

  test('missed: made up for once, or only noted if the setting is off', async () => {
    const first = await create({ schedule: { at: '2026-12-13T10:00:00Z' } });
    await tick('2026-12-15T10:00:00Z');
    expect(columnOf(first.id)).toBe('Umsetzung');

    await api('PATCH', '/api/schedule', { catch_up: false });
    const second = await create({ schedule: { at: '2026-12-16T10:00:00Z' } });
    await tick('2026-12-17T10:00:00Z');
    expect(columnOf(second.id)).toBe('Bereit');
    expect(app.ctx.repos.cards.get(second.id)!.schedule).toBeNull();
    expect(comments(second.id)[0]).toContain('verpasst');
  });
});

describe('recurring', () => {
  test('every occurrence gets a child card, the template stays', async () => {
    const template = await create({ schedule: weekly, labels: ['bericht'] });
    await tick('2026-12-14T07:00:30Z');
    await tick('2026-12-14T07:01:00Z');
    await tick('2026-12-21T07:00:30Z');

    expect(cards().map((c) => c.title)).toEqual([
      'Bericht',
      'Bericht (14.12.2026)',
      'Bericht (21.12.2026)',
    ]);
    const child = cards()[1]!;
    expect(child).toMatchObject({ schedule: null, labels: ['bericht'], body: template.body });
    expect(columnOf(child.id)).toBe('Umsetzung');
    expect(app.ctx.repos.runs.listByCard(child.id)).toHaveLength(1);
    expect(columnOf(template.id)).toBe('Bereit');
    expect(app.ctx.repos.runs.listByCard(template.id)).toEqual([]);
    expect(app.ctx.repos.cardEvents.listByCard(template.id).map((e) => e.type)).toContain(
      'schedule_child',
    );
    expect(jobs()).toMatchObject([{ run_at: '2026-12-28T07:00:00.000Z' }]);
  });

  test('several occurrences a day carry the time', async () => {
    await create({ schedule: { cron: '0 */6 * * *', tz: 'Europe/Berlin', until: null } });
    await tick('2026-12-12T11:00:30Z');
    expect(cards()[1]!.title).toBe('Bericht (12.12.2026 12:00)');
  });

  test('after a long pause only the latest missed occurrence is made up for', async () => {
    await create({ schedule: weekly });
    await tick('2027-01-06T12:00:00Z');
    expect(cards().map((c) => c.title)).toEqual(['Bericht', 'Bericht (04.01.2027)']);
    expect(jobs()).toMatchObject([{ run_at: '2027-01-11T07:00:00.000Z' }]);
  });

  test('without catch-up a missed occurrence only leaves a note', async () => {
    await api('PATCH', '/api/schedule', { catch_up: false });
    const template = await create({ schedule: weekly });
    await tick('2027-01-06T12:00:00Z');
    expect(cards()).toHaveLength(1);
    expect(comments(template.id)).toHaveLength(1);
    await tick('2027-01-11T07:00:30Z');
    expect(cards()).toHaveLength(2);
  });

  test('ends at `until`; changes, removal and archiving update the job', async () => {
    const card = await create({
      schedule: { ...weekly, until: '2026-12-20T00:00:00Z' },
    });
    await tick('2026-12-14T07:00:30Z');
    expect(jobs()).toEqual([]);
    await tick('2026-12-21T07:00:30Z');
    expect(cards()).toHaveLength(2);

    await api('PATCH', `/api/cards/${card.id}`, {
      schedule: { ...weekly, cron: '0 9 * * *' },
    });
    await tick('2026-12-21T07:01:00Z');
    expect(jobs()).toMatchObject([{ run_at: '2026-12-21T08:00:00.000Z' }]);
    await api('PATCH', `/api/cards/${card.id}`, { archived: true });
    await tick('2026-12-21T07:02:00Z');
    expect(jobs()).toEqual([]);
  });

  test('keeps the wall clock time over both DST changes', async () => {
    const template = { schedule: { cron: '0 8 * * *', tz: 'Europe/Berlin', until: null } };
    at('2027-03-26T12:00:00Z');
    cookies = await loginOwner(app);
    await create(template);
    await tick('2027-03-27T07:00:30Z');
    expect(jobs()).toMatchObject([{ run_at: '2027-03-28T06:00:00.000Z' }]);
    await tick('2027-10-30T06:00:30Z');
    expect(jobs()).toMatchObject([{ run_at: '2027-10-31T07:00:00.000Z' }]);
  });
});

describe('time arithmetic at DST changes (Europe/Berlin)', () => {
  const times = (cron: string, after: string, count = 3) =>
    nextRuns({ cron, tz: 'Europe/Berlin', until: null }, new Date(after), count).map((d) =>
      d.toISOString(),
    );

  test('a time in the spring gap runs right after it, once', () => {
    expect(times('30 2 * * *', '2027-03-27T00:00:00Z')).toEqual([
      '2027-03-27T01:30:00.000Z',
      '2027-03-28T01:00:00.000Z',
      '2027-03-29T00:30:00.000Z',
    ]);
  });

  test('a time that exists twice runs once', () => {
    expect(times('30 2 * * *', '2027-10-30T12:00:00Z', 2)).toEqual([
      '2027-10-31T00:30:00.000Z',
      '2027-11-01T01:30:00.000Z',
    ]);
    expect(
      latestRun(
        { cron: '30 2 * * *', tz: 'Europe/Berlin', until: null },
        new Date('2027-10-31T01:45:00Z'),
      )?.toISOString(),
    ).toBe('2027-10-31T00:30:00.000Z');
  });

  test('an hourly schedule keeps running through the repeated hour', () => {
    expect(times('0 * * * *', '2027-10-30T23:30:00Z')).toEqual([
      '2027-10-31T00:00:00.000Z',
      '2027-10-31T01:00:00.000Z',
      '2027-10-31T02:00:00.000Z',
    ]);
  });
});

test('invalid schedules are rejected when saved', async () => {
  for (const schedule of [
    { cron: '0 8 * *', tz: 'Europe/Berlin', until: null },
    { cron: '61 * * * *', tz: 'Europe/Berlin', until: null },
    { cron: '0 0 30 2 *', tz: 'Europe/Berlin', until: null },
    { cron: '0 8 * * *', tz: 'Mars/Base', until: null },
    { cron: '0 8 * * *', tz: 'Europe/Berlin', until: '2026-01-01T00:00:00Z' },
    { at: '2026-01-01T00:00:00Z' },
  ]) {
    expect(() => checkSchedule(schedule)).toThrow();
    const body = await api(
      'POST',
      '/api/projects/demo/cards',
      { column_id: column('Bereit'), title: 'x', schedule },
      400,
    );
    expect(body.error.code).toBe('schedule.invalid');
  }
});

test('preview: sentence to schedule with next dates; nothing is stored', async () => {
  const preview = await api('POST', '/api/schedule/preview', { text: 'jeden Montag um 8' });
  expect(preview).toEqual({
    schedule: weekly,
    description: 'jeden Montag um 08:00 Uhr',
    next: ['2026-12-14T07:00:00.000Z', '2026-12-21T07:00:00.000Z', '2026-12-28T07:00:00.000Z'],
  });
  expect(cards()).toEqual([]);
  const error = await api('POST', '/api/schedule/preview', { text: 'bald mal' }, 400);
  expect(error.error.code).toBe('schedule.not_understood');

  app.scheduleTranslator = { translate: async () => ({ ...weekly, cron: '0 10 * * *' }) };
  const other = await api('POST', '/api/schedule/preview', { text: 'bald mal' });
  expect(other.schedule.cron).toBe('0 10 * * *');
});
