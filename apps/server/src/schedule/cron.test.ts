/** Cron evaluation across DST changes, leap years, month ends and half-hour zones (HO-10). */
import { describe, expect, test } from 'vitest';
import { latestRun, nextRuns, type CronSchedule } from './cron.ts';

const sched = (cron: string, tz: string): CronSchedule => ({ cron, tz, until: null });
const iso = (dates: Date[]) => dates.map((d) => d.toISOString());

describe('daylight saving time', () => {
  test('spring gap (Berlin 2027-03-28): a time in the missing hour runs once, right after the gap', () => {
    const runs = nextRuns(
      sched('30 2 * * *', 'Europe/Berlin'),
      new Date('2027-03-26T12:00:00Z'),
      4,
    );
    // 27th 02:30 CET = 01:30Z; 28th 02:30 does not exist; 29th 02:30 CEST = 00:30Z.
    const days = iso(runs).map((s) => s.slice(0, 10));
    expect(new Set(days).size).toBe(days.length);
    expect(iso(runs)[0]).toBe('2027-03-27T01:30:00.000Z');
    expect(days.filter((d) => d === '2027-03-28')).toHaveLength(1);
    expect(iso(runs)).toContain('2027-03-29T00:30:00.000Z');
  });

  test('spring gap: a time outside the gap is unaffected', () => {
    const runs = nextRuns(sched('0 3 * * *', 'Europe/Berlin'), new Date('2027-03-27T12:00:00Z'), 2);
    expect(iso(runs)).toEqual(['2027-03-28T01:00:00.000Z', '2027-03-29T01:00:00.000Z']);
  });

  test('autumn overlap (Berlin 2027-10-31): a time in the doubled hour runs exactly once', () => {
    const runs = nextRuns(
      sched('30 2 * * *', 'Europe/Berlin'),
      new Date('2027-10-30T12:00:00Z'),
      3,
    );
    const onDay = iso(runs).filter(
      (s) => s.startsWith('2027-10-31') || s.startsWith('2027-11-01T01'),
    );
    expect(runs).toHaveLength(3);
    // 30th 02:30 CEST = 00:30Z is before `after`; the first run is the 31st (either occurrence, once).
    expect(onDay.filter((s) => s.startsWith('2027-10-31'))).toHaveLength(1);
    expect(new Set(iso(runs)).size).toBe(3);
  });

  test('autumn overlap: hourly jobs do not run twice in the same instant or skip an hour', () => {
    const runs = nextRuns(sched('0 * * * *', 'Europe/Berlin'), new Date('2027-10-30T23:30:00Z'), 5);
    const ms = runs.map((d) => d.getTime());
    for (let i = 1; i < ms.length; i++) expect(ms[i]! - ms[i - 1]!).toBe(3_600_000);
  });

  test('America/New_York spring and autumn', () => {
    const spring = nextRuns(
      sched('30 2 * * *', 'America/New_York'),
      new Date('2027-03-13T12:00:00Z'),
      3,
    );
    const springDays = iso(spring).map((s) => s.slice(0, 10));
    expect(new Set(springDays).size).toBe(springDays.length);
    const autumn = nextRuns(
      sched('30 1 * * *', 'America/New_York'),
      new Date('2027-11-06T12:00:00Z'),
      3,
    );
    const autumnDays = iso(autumn).map((s) => s.slice(0, 10));
    expect(new Set(autumnDays).size).toBe(autumnDays.length);
  });

  test('latestRun never returns a time in the future around the change', () => {
    const now = new Date('2027-03-28T01:10:00Z');
    const last = latestRun(sched('30 2 * * *', 'Europe/Berlin'), now)!;
    expect(last.getTime()).toBeLessThanOrEqual(now.getTime());
  });
});

describe('calendar edge cases', () => {
  test('29 February only exists in leap years', () => {
    const runs = nextRuns(sched('0 12 29 2 *', 'UTC'), new Date('2027-01-01T00:00:00Z'), 2);
    expect(iso(runs)).toEqual(['2028-02-29T12:00:00.000Z', '2032-02-29T12:00:00.000Z']);
  });

  test('day 31 skips months with fewer days', () => {
    const runs = nextRuns(sched('0 0 31 * *', 'UTC'), new Date('2027-01-31T00:00:01Z'), 4);
    expect(iso(runs)).toEqual([
      '2027-03-31T00:00:00.000Z',
      '2027-05-31T00:00:00.000Z',
      '2027-07-31T00:00:00.000Z',
      '2027-08-31T00:00:00.000Z',
    ]);
  });

  test('last-day expression L reaches the month end, also in a leap February', () => {
    const runs = nextRuns(sched('0 0 L * *', 'UTC'), new Date('2028-01-31T00:00:01Z'), 2);
    expect(iso(runs)).toEqual(['2028-02-29T00:00:00.000Z', '2028-03-31T00:00:00.000Z']);
  });
});

describe('time zones', () => {
  const after = new Date('2027-06-15T00:00:00Z');
  test.each([
    ['UTC', '0 9 * * *', '2027-06-15T09:00:00.000Z'],
    ['Europe/Berlin', '0 9 * * *', '2027-06-15T07:00:00.000Z'],
    ['America/New_York', '0 9 * * *', '2027-06-15T13:00:00.000Z'],
    ['Asia/Kolkata', '0 9 * * *', '2027-06-15T03:30:00.000Z'],
    ['Asia/Kolkata', '15 9 * * *', '2027-06-15T03:45:00.000Z'],
  ])('%s %s', (tz, cron, expected) => {
    expect(iso(nextRuns(sched(cron, tz), after, 1))).toEqual([expected]);
  });

  test('Asia/Kolkata has no daylight saving time', () => {
    const winter = nextRuns(
      sched('0 9 * * *', 'Asia/Kolkata'),
      new Date('2027-01-15T00:00:00Z'),
      1,
    );
    expect(iso(winter)).toEqual(['2027-01-15T03:30:00.000Z']);
  });

  test('the same wall time shifts in UTC with the season', () => {
    const winter = nextRuns(
      sched('0 9 * * *', 'Europe/Berlin'),
      new Date('2027-01-15T00:00:00Z'),
      1,
    );
    expect(iso(winter)).toEqual(['2027-01-15T08:00:00.000Z']);
  });
});
