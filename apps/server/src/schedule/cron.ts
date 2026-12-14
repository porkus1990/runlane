/**
 * Time arithmetic of card schedules (PLAN 7.3). Cron expressions are evaluated by croner, which
 * follows Vixie cron at DST changes (README "DST handling", croner 11.1): a fixed time that does not
 * exist runs right after the gap, one that exists twice runs once.
 */
import { Cron } from 'croner';
import type { Schedule } from '@werkbank/shared';
import { AppError } from '../errors.ts';

export type CronSchedule = Extract<Schedule, { cron: string }>;

/** A one-off time this far in the past is still accepted (inputs have minute precision). */
const PAST_TOLERANCE_MS = 2 * 60_000;

const job = (cron: string, tz: string) =>
  new Cron(cron, { timezone: tz, mode: '5-part', paused: true });

const invalid = (message: string) => new AppError(400, 'schedule.invalid', message);

export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The next `count` occurrences after `after`, none later than `until`. */
export function nextRuns(schedule: CronSchedule, after: Date, count: number): Date[] {
  const until = schedule.until ? Date.parse(schedule.until) : Infinity;
  return job(schedule.cron, schedule.tz)
    .nextRuns(count, after)
    .filter((date) => date.getTime() <= until);
}

export const nextRun = (schedule: CronSchedule, after: Date): Date | null =>
  nextRuns(schedule, after, 1)[0] ?? null;

/** The most recent occurrence at or before `now` (and `until`). */
export function latestRun(schedule: CronSchedule, now: Date): Date | null {
  const end = schedule.until ? Math.min(now.getTime(), Date.parse(schedule.until)) : now.getTime();
  // `previousRuns` excludes the reference second.
  return job(schedule.cron, schedule.tz).previousRuns(1, new Date(end + 1000))[0] ?? null;
}

/** Throws `schedule.invalid` for schedules that could never run. */
export function checkSchedule(schedule: Schedule, now = new Date()): void {
  if ('at' in schedule) {
    if (Date.parse(schedule.at) < now.getTime() - PAST_TOLERANCE_MS) {
      throw invalid('Der Zeitpunkt liegt in der Vergangenheit.');
    }
    return;
  }
  if (!isTimeZone(schedule.tz)) throw invalid(`Unbekannte Zeitzone „${schedule.tz}“.`);
  let next: Date | null;
  try {
    next = job(schedule.cron, schedule.tz).nextRun(now);
  } catch {
    throw invalid(
      `Ungültiger Cron-Ausdruck „${schedule.cron}“ (Minute Stunde Tag Monat Wochentag).`,
    );
  }
  if (!next) throw invalid('Dieser Cron-Ausdruck trifft auf keinen Termin zu.');
  if (schedule.until && next.getTime() > Date.parse(schedule.until)) {
    throw invalid('Bis zum Enddatum gibt es keinen Termin mehr.');
  }
}

/** Wall clock time of an instant in a time zone. */
export interface WallTime {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export function wallTime(date: Date, tz: string): WallTime {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
  };
}

const asUtc = (w: WallTime) => Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);

/**
 * The instant of a wall clock time; out-of-range days and hours roll over. A time that exists twice
 * means the first one, a time in the spring gap moves forward by the gap.
 */
export function zonedTime(wall: WallTime, tz: string): Date {
  const target = asUtc(wall);
  const offset = (at: number) => asUtc(wallTime(new Date(at), tz)) - at;
  const before = offset(target - 86_400_000);
  const after = offset(target + 86_400_000);
  const matches = [target - before, target - after]
    .filter((at) => asUtc(wallTime(new Date(at), tz)) === target)
    .sort((a, b) => a - b);
  return new Date(matches[0] ?? target - before);
}
