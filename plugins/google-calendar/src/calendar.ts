/**
 * The two calls of the Google Calendar API v3 that the tools need:
 * https://developers.google.com/workspace/calendar/api/v3/reference/events/list
 * https://developers.google.com/workspace/calendar/api/v3/reference/events/insert
 * Scope `calendar.events` covers both.
 */
import { createGoogleClient, type GoogleClient } from '@werkbank/plugin-sdk';

const BASE = 'https://www.googleapis.com/calendar/v3';

export type CalendarClient = GoogleClient;

export function createCalendarClient(
  token: string,
  renew?: string,
  fetcher: typeof fetch = fetch,
): CalendarClient {
  return createGoogleClient({ service: 'Google Kalender', base: BASE, token, renew, fetcher });
}

interface EventTime {
  date?: string;
  dateTime?: string;
  timeZone?: string;
}

interface EventResource {
  id: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  start?: EventTime;
  end?: EventTime;
  attendees?: { email?: string; responseStatus?: string }[];
}

const eventsPath = (calendarId: string) => `/calendars/${encodeURIComponent(calendarId)}/events`;

export interface ListQuery {
  calendar_id: string;
  from: string;
  to: string;
  query?: string | undefined;
  max_results: number;
}

export async function listEvents(client: CalendarClient, q: ListQuery) {
  const params = new URLSearchParams({
    timeMin: q.from,
    timeMax: q.to,
    // Single instances of recurring events; `orderBy=startTime` requires it.
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: String(q.max_results),
    ...(q.query ? { q: q.query } : {}),
  });
  const list = await client.request<{ items?: EventResource[]; nextPageToken?: string }>(
    `${eventsPath(q.calendar_id)}?${params}`,
  );
  return {
    events: (list.items ?? []).map((event) => ({
      id: event.id,
      title: event.summary ?? '',
      start: event.start?.dateTime ?? event.start?.date ?? '',
      end: event.end?.dateTime ?? event.end?.date ?? '',
      location: event.location ?? '',
      description: (event.description ?? '').slice(0, 2000),
      attendees: (event.attendees ?? []).flatMap((a) => (a.email ? [a.email] : [])),
    })),
    more: Boolean(list.nextPageToken),
  };
}

export interface NewEvent {
  calendar_id?: string | undefined;
  title: string;
  start: string;
  end: string;
  time_zone?: string | undefined;
  location?: string | undefined;
  description?: string | undefined;
  attendees?: string[] | undefined;
}

export const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);

export async function createEvent(client: CalendarClient, event: NewEvent) {
  const time = (value: string): EventTime =>
    isDate(value)
      ? { date: value }
      : { dateTime: value, ...(event.time_zone ? { timeZone: event.time_zone } : {}) };
  // Invited people get a mail: the approval preview lists them, so this is what was approved.
  const params = new URLSearchParams({ sendUpdates: 'all' });
  const created = await client.request<EventResource>(
    `${eventsPath(event.calendar_id ?? 'primary')}?${params}`,
    {
      summary: event.title,
      start: time(event.start),
      end: time(event.end),
      ...(event.location ? { location: event.location } : {}),
      ...(event.description ? { description: event.description } : {}),
      ...(event.attendees?.length
        ? { attendees: event.attendees.map((email) => ({ email })) }
        : {}),
    },
  );
  return { event_id: created.id, link: created.htmlLink ?? '' };
}
