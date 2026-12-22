import { CalendarError } from './client.ts';

export const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value);
const offset = (value: string) => value.match(/(?:Z|[+-]\d{2}:\d{2})$/)?.[0];
const day = 86_400_000;

function formatter(timeZone: string) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
    hourCycle: 'h23',
  });
}

function instant(value: string, zone?: string): number {
  const format = zone ? formatter(zone) : null;
  const explicitOffset = offset(value);
  if (explicitOffset) {
    const parsed = Date.parse(value);
    if (format && Date.parse(`${value.slice(0, -explicitOffset.length)}Z`) !== localTime(parsed)) {
      throw new Error('zone and offset differ');
    }
    return parsed;
  }
  if (!format) throw new Error('missing zone');
  const wallTime = Date.parse(`${isDate(value) ? `${value}T00:00:00` : value}Z`);
  const possibleOffsets = new Set(
    [-day, 0, day].map((delta) => localTime(wallTime + delta) - (wallTime + delta)),
  );
  const candidates = [...possibleOffsets]
    .map((candidate) => wallTime - candidate)
    .filter((candidate) => localTime(candidate) === wallTime);
  if (candidates.length !== 1) throw new Error('nonexistent or ambiguous local time');
  return candidates[0]!;

  function localTime(time: number) {
    return Date.parse(`${format!.format(time).replace(' ', 'T').replace(',', '.')}Z`);
  }
}

export interface EventWindow {
  start: string;
  end: string;
  time_zone?: string | undefined;
}

export function eventTime(window: EventWindow, calendarZone?: string) {
  const allDay = isDate(window.start);
  const zone = allDay ? (calendarZone ?? window.time_zone) : window.time_zone;
  try {
    if (allDay !== isDate(window.end)) throw new Error('mixed event time types');
    if (allDay && window.time_zone && calendarZone && window.time_zone !== calendarZone) {
      throw new Error('all-day event uses calendar zone');
    }
    const from = allDay && !zone ? Date.parse(window.start) : instant(window.start, zone);
    const to = allDay && !zone ? Date.parse(window.end) : instant(window.end, zone);
    if (!(to > from)) throw new Error('end is before the start');
    return {
      from,
      to,
      all_day: allDay,
      time_zone: zone ?? offset(window.start) ?? null,
      duration_minutes: (to - from) / 60_000,
      duration_days: allDay ? (Date.parse(window.end) - Date.parse(window.start)) / day : null,
    };
  } catch {
    throw new CalendarError(
      'calendar.invalid_time',
      'Ungültige Terminzeit. Bei mehrdeutiger Ortszeit Zeitversatz angeben. / Invalid event time. Supply an offset for ambiguous local times.',
    );
  }
}
