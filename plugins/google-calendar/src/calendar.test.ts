/** The calendar tools against a fake API; no real calendar is ever touched. */
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { loadManifest, toolId } from '@werkbank/plugin-sdk';
import { connectPlugin } from '@werkbank/plugin-sdk/testing';
import { createCalendarClient } from './calendar.ts';
import { calendarPlugin } from './tools.ts';

function fake(answer: (url: URL, token: string) => Response) {
  const calls: { url: URL; method: string; body: unknown }[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const parsed = new URL(String(url));
    calls.push({
      url: parsed,
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return answer(parsed, (init?.headers as Record<string, string>)['Authorization'] ?? '');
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
    expect(manifest.tools['google-calendar.create_event']).toEqual({
      effect: 'external',
      approval_preview: 'event',
    });
  });

  test('lists the events of a period', async () => {
    const { calls, fetcher } = fake(() =>
      Response.json({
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
    const { calls, fetcher } = fake((url, token) => {
      if (url.pathname === '/api/plugin-token') return Response.json({ access_token: 'new-token' });
      if (token === 'Bearer old-token') return Response.json({}, { status: 401 });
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
      start: { dateTime: event.start },
      end: { dateTime: event.end },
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
