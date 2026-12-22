/** The calendar tools against a fake API; no real calendar is ever touched. */
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { loadManifest, toolId } from '@werkbank/plugin-sdk';
import { connectPlugin } from '@werkbank/plugin-sdk/testing';
import { createCalendarClient } from './calendar.ts';
import { calendarPlugin } from './tools.ts';

function fake(answer: (url: URL, token: string, init?: RequestInit) => Response) {
  const calls: { url: URL; method: string; body: unknown; revision: string | null }[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const parsed = new URL(String(url));
    calls.push({
      url: parsed,
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      revision: new Headers(init?.headers).get('If-Match'),
    });
    return answer(parsed, new Headers(init?.headers).get('Authorization') ?? '', init);
  }) as typeof fetch;
  return { calls, fetcher };
}

const connect = (fetcher: typeof fetch, renew?: string) =>
  connectPlugin(calendarPlugin(createCalendarClient('old-token', renew, fetcher)));

const event = {
  title: 'Treffen mit Max',
  start: '2026-12-17T14:00:00+01:00',
  end: '2026-12-17T15:00:00+01:00',
};

describe('google-calendar', () => {
  test('manifest and server name the same tools', async () => {
    const { manifest } = loadManifest(dirname(dirname(fileURLToPath(import.meta.url))), {
      builtin: true,
    });
    const { tools } = await (await connect(fake(() => Response.json({})).fetcher)).listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      Object.keys(manifest.tools)
        .map((key) => toolId(manifest.id, key))
        .sort(),
    );
    expect(manifest.tools['google-calendar.create_event']).toMatchObject({
      effect: 'external',
      approval_preview: 'event',
      approval_required: true,
    });
  });

  test('lists the events of a period', async () => {
    const { calls, fetcher } = fake(() =>
      Response.json({
        accessRole: 'reader',
        timeZone: 'Europe/Berlin',
        items: [
          {
            id: 'e1',
            summary: 'Zahnarzt',
            start: { date: '2026-12-18' },
            end: { date: '2026-12-19' },
          },
        ],
      }),
    );
    const result = await (
      await connect(fetcher)
    ).callTool({
      name: 'google-calendar.list_events',
      arguments: { from: '2026-12-17T00:00:00+01:00', to: '2026-12-24T00:00:00+01:00' },
    });
    expect(JSON.parse((result.content as { text: string }[])[0]!.text)).toMatchObject({
      events: [{ id: 'e1', title: 'Zahnarzt', start: '2026-12-18' }],
      more: false,
    });
    expect(calls[0]!.url.pathname).toBe('/calendar/v3/calendars/primary/events');
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({
      timeMin: '2026-12-17T00:00:00+01:00',
      timeMax: '2026-12-24T00:00:00+01:00',
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '20',
    });
  });

  test('creates an event, invites, and renews an expired token', async () => {
    const { calls, fetcher } = fake((url, token, init) => {
      if (url.pathname === '/api/plugin-token') return Response.json({ access_token: 'new-token' });
      if (token === 'Bearer old-token') return Response.json({}, { status: 401 });
      if (init?.method === 'GET') return Response.json({ accessRole: 'owner' });
      return Response.json({ id: 'created', htmlLink: 'https://calendar.google.com/x' });
    });
    const renew = Buffer.from(
      JSON.stringify({ urls: ['http://127.0.0.1:1/api/plugin-token'], ticket: 't' }),
    ).toString('base64url');
    const result = await (
      await connect(fetcher, renew)
    ).callTool({
      name: 'google-calendar.create_event',
      arguments: { ...event, attendees: ['max@example.org'] },
    });
    expect(result.isError).toBeFalsy();
    const sent = calls.at(-1)!;
    expect(sent.method).toBe('POST');
    expect(sent.url.searchParams.get('sendUpdates')).toBe('all');
    expect(sent.body).toEqual({
      summary: 'Treffen mit Max',
      start: { dateTime: '2026-12-17T13:00:00.000Z' },
      end: { dateTime: '2026-12-17T14:00:00.000Z' },
      attendees: [{ email: 'max@example.org' }],
    });
  });

  test.each([
    ['an end before the start', { ...event, end: '2026-12-17T13:00:00+01:00' }],
    ['a local time without zone', { ...event, start: '2026-12-17T14:00:00' }],
    ['a date mixed with a time', { ...event, start: '2026-12-17' }],
    ['unknown fields', { ...event, recurrence: ['RRULE:FREQ=DAILY'] }],
  ])('refuses %s without calling Google', async (_name, args) => {
    const { calls, fetcher } = fake(() => Response.json({ id: 'x' }));
    const result = await (
      await connect(fetcher)
    ).callTool({
      name: 'google-calendar.create_event',
      arguments: args,
    });
    expect(result.isError).toBe(true);
    expect(calls).toEqual([]);
  });
});

const writeGrant = { accessRole: 'writer', timeZone: 'Europe/Berlin' };
const testCalendar = 'anonymous-test-calendar';
const dstEvent = {
  calendar_id: testCalendar,
  title: 'Calendar fixture',
  start: '2026-10-25T02:10:00+02:00',
  end: '2026-10-25T02:40:00+01:00',
  time_zone: 'Europe/Berlin',
  attendees: ['participant@example.org'],
  operation_id: 'anonymous-operation',
};

function output(result: { content?: unknown }) {
  return JSON.parse((result.content as { text: string }[])[0]!.text);
}

const testTarget = {
  calendar_id: testCalendar,
  event_id: 'example-event',
  expected_revision: '"v1"',
};

const textResult = (result: { content?: unknown }) =>
  (result.content as { text: string }[])[0]!.text;

test('previews, creates, moves and deletes a standalone event across the DST transition', async () => {
  let stored: { id: string; etag: string } | undefined;
  const { calls, fetcher } = fake((url, _token, init) => {
    if (init?.method === 'POST') {
      stored = { ...JSON.parse(String(init.body)), etag: '"v1"' };
      return Response.json(stored);
    }
    if (init?.method === 'PATCH') {
      if (new Headers(init.headers).get('If-Match') !== stored?.etag)
        return Response.json({}, { status: 412 });
      stored = { ...stored, ...JSON.parse(String(init.body)), etag: '"v2"' };
      return Response.json(stored);
    }
    if (init?.method === 'DELETE') {
      if (new Headers(init.headers).get('If-Match') !== stored?.etag)
        return Response.json({}, { status: 412 });
      stored = undefined;
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith('/events')) {
      return Response.json({ ...writeGrant, items: stored ? [stored] : [] });
    }
    return stored ? Response.json(stored) : Response.json({}, { status: 404 });
  });
  const plugin = await connect(fetcher);
  const call = (action: string, args: Record<string, unknown>) =>
    plugin.callTool({ name: `google-calendar.${action}`, arguments: args });

  expect(output(await call('preview_event', dstEvent))).toMatchObject({
    duration_minutes: 90,
    time_zone: 'Europe/Berlin',
    attendees: ['participant@example.org'],
    kind: 'single',
    conflict: false,
  });
  const { event_id } = output(await call('create_event', dstEvent));
  expect(event_id).toMatch(/^[a-f0-9]{64}$/);
  expect(calls.find((entry) => entry.method === 'POST')?.body).toMatchObject({
    start: { dateTime: '2026-10-25T00:10:00.000Z', timeZone: 'Europe/Berlin' },
    end: { dateTime: '2026-10-25T01:40:00.000Z', timeZone: 'Europe/Berlin' },
  });
  expect(textResult(await call('create_event', dstEvent))).toContain('calendar.conflict');
  expect(calls.filter((entry) => entry.method === 'POST')).toHaveLength(1);
  const target = { ...testTarget, event_id };
  expect(
    output(await call('read_event', { calendar_id: target.calendar_id, event_id })),
  ).toMatchObject({
    event: { title: dstEvent.title, revision: '"v1"' },
  });
  expect(
    output(
      await call('move_event', {
        ...target,
        start: '2026-10-25T03:00:00+01:00',
        end: '2026-10-25T04:30:00+01:00',
        time_zone: 'Europe/Berlin',
      }),
    ),
  ).toMatchObject({ revision: '"v2"' });
  expect(textResult(await call('delete_event', target))).toContain('calendar.stale');
  expect(output(await call('delete_event', { ...target, expected_revision: '"v2"' }))).toEqual({
    event_id,
    deleted: true,
  });
  expect(stored).toBeUndefined();
  expect(
    calls.filter(({ revision }) => revision).map(({ method, revision }) => [method, revision]),
  ).toEqual([
    ['PATCH', '"v1"'],
    ['DELETE', '"v2"'],
  ]);
});

test.each(['reader', 'freeBusyReader', undefined])(
  'fails closed for write role %s',
  async (accessRole) => {
    const { calls, fetcher } = fake(() => Response.json({ accessRole }));
    const plugin = await connect(fetcher);
    for (const [action, args] of [
      ['create_event', dstEvent],
      ['move_event', { ...testTarget, start: dstEvent.start, end: dstEvent.end }],
      ['delete_event', testTarget],
    ] as const) {
      const result = await plugin.callTool({ name: `google-calendar.${action}`, arguments: args });
      expect(result.isError).toBe(true);
      expect(textResult(result)).toContain('calendar.forbidden');
    }
    expect(calls.every(({ method }) => method === 'GET')).toBe(true);
  },
);

test('rejects a recurring instance and an ETag changed after the provider read', async () => {
  const { calls, fetcher } = fake((url, _token, init) => {
    if (url.pathname.endsWith('/events')) return Response.json(writeGrant);
    if (url.pathname.endsWith('/recurring-event')) {
      return Response.json({ id: 'recurring-event', etag: '"v1"', recurringEventId: 'series' });
    }
    if (init?.method === 'DELETE') return Response.json({}, { status: 412 });
    return Response.json({ id: testTarget.event_id, etag: '"v1"', organizer: { self: false } });
  });
  const plugin = await connect(fetcher);
  const remove = (args: typeof testTarget) =>
    plugin.callTool({ name: 'google-calendar.delete_event', arguments: args });
  expect(textResult(await remove({ ...testTarget, event_id: 'recurring-event' }))).toContain(
    'calendar.series',
  );
  expect(textResult(await remove(testTarget))).toContain('calendar.stale');
  expect(calls.filter(({ method }) => method === 'DELETE')).toHaveLength(1);
});

test('a write with unknown effect is not retried during the same connection', async () => {
  const { calls, fetcher } = fake((_url, _token, init) =>
    init?.method === 'POST' ? Response.json({}, { status: 503 }) : Response.json(writeGrant),
  );
  const plugin = await connect(fetcher);
  const create = () =>
    plugin.callTool({ name: 'google-calendar.create_event', arguments: dstEvent });
  expect(textResult(await create())).toContain('calendar.unknown_result');
  expect(textResult(await create())).toContain('calendar.write_blocked');
  expect(calls.filter(({ method }) => method === 'POST')).toHaveLength(1);
});

test('ambiguous and nonexistent local time fail before any provider call', async () => {
  const { calls, fetcher } = fake(() => Response.json(writeGrant));
  const plugin = await connect(fetcher);
  for (const start of ['2026-10-25T02:10:00', '2026-03-29T02:10:00']) {
    const result = await plugin.callTool({
      name: 'google-calendar.create_event',
      arguments: { ...dstEvent, start, end: `${start.slice(0, 10)}T03:40:00` },
    });
    expect(textResult(result)).toContain('calendar.invalid_time');
  }
  expect(calls).toEqual([]);
});

test.each([
  [401, 'calendar.authentication'],
  [403, 'calendar.forbidden'],
  [429, 'calendar.rate_limit'],
])('maps a provider HTTP %s read failure without writing', async (status, error) => {
  const { calls, fetcher } = fake(() =>
    Response.json({}, { status, headers: { 'Retry-After': '60' } }),
  );
  const plugin = await connect(fetcher);
  const result = await plugin.callTool({
    name: 'google-calendar.create_event',
    arguments: dstEvent,
  });
  expect(result.isError).toBe(true);
  expect(textResult(result)).toContain(error);
  if (status === 429) expect(textResult(result)).toContain('Retry-After: 60');
  expect(calls.map(({ method }) => method)).toEqual(['GET']);
});
