import { createHash } from 'node:crypto';
import { CalendarError, type CalendarClient } from './client.ts';
import { eventTime, isDate, type EventWindow } from './time.ts';

export { createCalendarClient, type CalendarClient } from './client.ts';

interface EventTime {
  date?: string;
  dateTime?: string;
  timeZone?: string;
}

interface EventResource {
  id: string;
  etag?: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  start?: EventTime;
  end?: EventTime;
  attendees?: { email?: string }[];
  organizer?: { self?: boolean };
  recurrence?: string[];
  recurringEventId?: string;
  transparency?: string;
}

interface EventList {
  accessRole?: string;
  timeZone?: string;
  items?: EventResource[];
  nextPageToken?: string;
}

const eventsPath = (calendarId: string) => `/calendars/${encodeURIComponent(calendarId)}/events`;
const eventPath = (calendarId: string, id: string) =>
  `${eventsPath(calendarId)}/${encodeURIComponent(id)}`;

function permissions(list: EventList, write = false) {
  const canWrite = list.accessRole === 'writer' || list.accessRole === 'owner';
  if (!(canWrite || (!write && list.accessRole === 'reader'))) {
    throw new CalendarError('calendar.forbidden', 'Kalenderrecht fehlt. / Calendar access denied.');
  }
  return { read: true, write: canWrite };
}

async function calendarDetails(client: CalendarClient, calendarId: string, write = false) {
  const list = await client.request<EventList>(
    `${eventsPath(calendarId)}?maxResults=1&fields=accessRole%2CtimeZone`,
  );
  return { permissions: permissions(list, write), time_zone: list.timeZone ?? null };
}

function confirmedWindow(event: EventWindow, calendarZone?: string) {
  if (isDate(event.start) && !calendarZone) {
    throw new CalendarError(
      'calendar.missing_zone',
      'Kalenderzeitzone fehlt. / Calendar time zone is missing.',
    );
  }
  return eventTime(event, calendarZone);
}

function eventView(event: EventResource, timeZone?: string) {
  const start = event.start?.dateTime ?? event.start?.date ?? '';
  const end = event.end?.dateTime ?? event.end?.date ?? '';
  let times: ReturnType<typeof eventTime> | undefined;
  try {
    const zone = !/(Z|[+-]\d{2}:\d{2})$/.test(start)
      ? (event.start?.timeZone ?? timeZone)
      : undefined;
    times = eventTime({ start, end, time_zone: zone }, timeZone);
  } catch {
    // Google may omit dates and details after cancellation or redaction.
  }
  return {
    id: event.id,
    title: event.summary ?? '',
    start,
    end,
    time_zone: event.start?.timeZone ?? times?.time_zone ?? timeZone ?? null,
    duration_minutes: times?.duration_minutes ?? null,
    duration_days: times?.duration_days ?? null,
    location: event.location ?? '',
    description: (event.description ?? '').slice(0, 2000),
    attendees: (event.attendees ?? []).flatMap((a) => (a.email ? [a.email] : [])),
    kind: event.recurringEventId ? 'occurrence' : event.recurrence?.length ? 'series' : 'single',
    foreign_invitation: event.organizer?.self === false,
    revision: event.etag ?? null,
  };
}

export interface ListQuery {
  calendar_id: string;
  from: string;
  to: string;
  query?: string | undefined;
  max_results: number;
}

export async function listEvents(client: CalendarClient, q: ListQuery) {
  eventTime({ start: q.from, end: q.to });
  const params = new URLSearchParams({
    timeMin: q.from,
    timeMax: q.to,
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: String(q.max_results),
    ...(q.query ? { q: q.query } : {}),
  });
  const list = await client.request<EventList>(`${eventsPath(q.calendar_id)}?${params}`);
  return {
    permissions: permissions(list),
    events: (list.items ?? []).map((event) => eventView(event, list.timeZone)),
    more: Boolean(list.nextPageToken),
  };
}

export interface NewEvent extends EventWindow {
  calendar_id?: string | undefined;
  title: string;
  location?: string | undefined;
  description?: string | undefined;
  attendees?: string[] | undefined;
  operation_id?: string | undefined;
}

interface EventTarget {
  calendar_id: string;
  event_id: string;
}

interface VersionedEventTarget extends EventTarget {
  expected_revision: string;
}

export async function readEvent(client: CalendarClient, target: EventTarget) {
  const calendar = await calendarDetails(client, target.calendar_id);
  const event = await client.request<EventResource>(eventPath(target.calendar_id, target.event_id));
  if (event.id !== target.event_id)
    throw new CalendarError('calendar.not_found', 'Termin fehlt. / Event not found.');
  return { ...calendar, event: eventView(event, calendar.time_zone ?? undefined) };
}

function eventTimes(event: EventWindow, timing: ReturnType<typeof eventTime>) {
  const time = (value: string, instant: number): EventTime =>
    isDate(value)
      ? { date: value }
      : {
          dateTime: new Date(instant).toISOString(),
          ...(event.time_zone ? { timeZone: event.time_zone } : {}),
        };
  return { start: time(event.start, timing.from), end: time(event.end, timing.to) };
}

async function hasConflict(
  client: CalendarClient,
  id: string,
  timing: ReturnType<typeof eventTime>,
  ownId?: string,
) {
  // Google Calendar ignores milliseconds in these query parameters. Round outwards.
  const params = new URLSearchParams({
    timeMin: new Date(Math.floor(timing.from / 1000) * 1000).toISOString(),
    timeMax: new Date(Math.ceil(timing.to / 1000) * 1000).toISOString(),
    singleEvents: 'true',
    maxResults: '250',
  });
  const response = await client.request<EventList>(`${eventsPath(id)}?${params}`);
  permissions(response, true);
  return (
    Boolean(response.nextPageToken) ||
    (response.items ?? []).some(
      (event) =>
        event.id !== ownId && event.status !== 'cancelled' && event.transparency !== 'transparent',
    )
  );
}

export async function previewEvent(client: CalendarClient, event: NewEvent) {
  eventTime(event);
  const calendarId = event.calendar_id ?? 'primary';
  const calendar = await calendarDetails(client, calendarId);
  const timing = confirmedWindow(event, calendar.time_zone ?? undefined);
  return {
    permissions: calendar.permissions,
    calendar_id: calendarId,
    kind: 'single',
    title: event.title,
    start: event.start,
    end: event.end,
    time_zone: timing.time_zone,
    duration_minutes: timing.duration_minutes,
    duration_days: timing.duration_days,
    attendees: event.attendees ?? [],
    conflict: calendar.permissions.write ? await hasConflict(client, calendarId, timing) : null,
  };
}

const pending = new WeakMap<CalendarClient, Set<string>>();

async function writeOnce<T>(client: CalendarClient, calendarId: string, action: () => Promise<T>) {
  let calendars = pending.get(client);
  if (!calendars) pending.set(client, (calendars = new Set()));
  if (calendars.has(calendarId)) {
    throw new CalendarError(
      'calendar.write_blocked',
      'Kalender hat einen laufenden oder ungeklärten Schreibvorgang. / Calendar has a pending or unresolved write.',
    );
  }
  calendars.add(calendarId);
  try {
    const result = await action();
    calendars.delete(calendarId);
    return result;
  } catch (error) {
    if (!(error instanceof CalendarError && error.code === 'calendar.unknown_result'))
      calendars.delete(calendarId);
    throw error;
  }
}

function rejectConflict(conflict: boolean) {
  if (conflict)
    throw new CalendarError('calendar.conflict', 'Kalenderkonflikt. / Calendar conflict.');
}

const notify = '?sendUpdates=all';

export async function createEvent(client: CalendarClient, event: NewEvent) {
  eventTime(event);
  const id = event.calendar_id ?? 'primary';
  return writeOnce(client, id, async () => {
    const calendar = await calendarDetails(client, id, true);
    const timing = confirmedWindow(event, calendar.time_zone ?? undefined);
    rejectConflict(await hasConflict(client, id, timing));
    const created = await client.request<EventResource>(`${eventsPath(id)}${notify}`, {
      method: 'POST',
      body: {
        // Google Calendar accepts a client-generated base32hex event ID. Hex is a subset.
        ...(event.operation_id
          ? { id: createHash('sha256').update(event.operation_id).digest('hex') }
          : {}),
        summary: event.title,
        ...eventTimes(event, timing),
        ...(event.location ? { location: event.location } : {}),
        ...(event.description ? { description: event.description } : {}),
        ...(event.attendees?.length
          ? { attendees: event.attendees.map((email) => ({ email })) }
          : {}),
      },
    });
    if (!created?.id)
      throw new CalendarError(
        'calendar.unknown_result',
        'Terminquittung fehlt. / Event receipt is missing.',
      );
    return { event_id: created.id, link: created.htmlLink ?? '', revision: created.etag ?? null };
  });
}

async function currentEvent(client: CalendarClient, target: VersionedEventTarget) {
  const calendar = await calendarDetails(client, target.calendar_id, true);
  const path = eventPath(target.calendar_id, target.event_id);
  const event = await client.request<EventResource>(path);
  if (event.id !== target.event_id || event.status === 'cancelled') {
    throw new CalendarError('calendar.not_found', 'Termin fehlt. / Event not found.');
  }
  if (event.etag !== target.expected_revision) {
    throw new CalendarError('calendar.stale', 'Neue Vorschau erforderlich. / Refresh the preview.');
  }
  if (event.recurringEventId || event.recurrence?.length) {
    throw new CalendarError(
      'calendar.series',
      'Nur Einzeltermine lassen sich ändern. / Only standalone events can be changed.',
    );
  }
  return { calendar, path };
}

export async function moveEvent(
  client: CalendarClient,
  target: VersionedEventTarget & EventWindow,
) {
  eventTime(target);
  return writeOnce(client, target.calendar_id, async () => {
    const { calendar, path } = await currentEvent(client, target);
    const timing = confirmedWindow(target, calendar.time_zone ?? undefined);
    rejectConflict(await hasConflict(client, target.calendar_id, timing, target.event_id));
    const moved = await client.request<EventResource>(`${path}${notify}`, {
      method: 'PATCH',
      body: eventTimes(target, timing),
      revision: target.expected_revision,
    });
    if (moved?.id !== target.event_id)
      throw new CalendarError(
        'calendar.unknown_result',
        'Terminquittung fehlt. / Event receipt is missing.',
      );
    return { event_id: moved.id, revision: moved.etag ?? null };
  });
}

export async function deleteEvent(client: CalendarClient, target: VersionedEventTarget) {
  return writeOnce(client, target.calendar_id, async () => {
    const { path } = await currentEvent(client, target);
    await client.request<void>(`${path}${notify}`, {
      method: 'DELETE',
      revision: target.expected_revision,
    });
    return { event_id: target.event_id, deleted: true };
  });
}
