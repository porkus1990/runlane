import { describe, expect, test } from 'vitest';
import { describeCron } from './describe.ts';
import { parseGerman } from './german.ts';

/** Saturday, 12.12.2026, 10:00 in Berlin. */
const now = new Date('2026-12-12T09:00:00Z');
const parse = (text: string) => parseGerman(text, { now, timeZone: 'Europe/Berlin' });

describe('recurring', () => {
  test.each([
    ['jeden Montag um 8', '0 8 * * 1'],
    ['Jeden Montag um 8 Uhr.', '0 8 * * 1'],
    ['montags um 8:30', '30 8 * * 1'],
    ['jede Woche am Freitag um 17 Uhr', '0 17 * * 5'],
    ['montags und donnerstags um 18 Uhr', '0 18 * * 1,4'],
    ['jeden Montag, Mittwoch und Freitag um 7.15 Uhr', '15 7 * * 1,3,5'],
    ['täglich um 8', '0 8 * * *'],
    ['jeden Tag um 6 Uhr 45', '45 6 * * *'],
    ['jeden Morgen um 7', '0 7 * * *'],
    ['jeden Abend um 8', '0 20 * * *'],
    ['täglich mittags', '0 12 * * *'],
    ['täglich um Mitternacht', '0 0 * * *'],
    ['täglich um 8 und 17 Uhr', '0 8,17 * * *'],
    ['jeden Tag um halb neun', '30 8 * * *'],
    ['werktags um 9', '0 9 * * 1-5'],
    ['montags bis freitags um 9 Uhr', '0 9 * * 1-5'],
    ['von Freitag bis Sonntag um 9 Uhr', '0 9 * * 5,6,0'],
    ['am Wochenende um 10', '0 10 * * 6,0'],
    ['jeden ersten Montag im Monat um 9', '0 9 * * 1#1'],
    ['am letzten Freitag des Monats um 16 Uhr', '0 16 * * 5#L'],
    ['am 1. jedes Monats um 6 Uhr', '0 6 1 * *'],
    ['monatlich am 15. um 12 Uhr', '0 12 15 * *'],
    ['am letzten Tag jedes Monats um 23 Uhr', '0 23 L * *'],
    ['jedes Jahr am 24.12. um 10', '0 10 24 12 *'],
    ['jährlich am 1. März um 9 Uhr', '0 9 1 3 *'],
    ['stündlich', '0 * * * *'],
    ['jede Minute', '* * * * *'],
    ['alle 15 Minuten', '*/15 * * * *'],
    ['alle zwei Stunden', '0 */2 * * *'],
    ['werktags alle 30 Minuten', '*/30 * * * 1-5'],
  ])('%s', (text, cron) => {
    expect(parse(text)).toEqual({ cron, tz: 'Europe/Berlin', until: null });
    expect(describeCron(cron)).not.toBeNull();
  });

  test('with an end date (end of that day)', () => {
    expect(parse('jeden Montag um 8 bis 31.3.')).toMatchObject({
      until: '2027-03-31T21:59:00.000Z',
    });
  });
});

describe('once', () => {
  test.each([
    ['morgen um 9', '2026-12-13T08:00:00.000Z'],
    ['übermorgen 14 Uhr', '2026-12-14T13:00:00.000Z'],
    ['heute um 18:00', '2026-12-12T17:00:00.000Z'],
    ['um 9 Uhr', '2026-12-13T08:00:00.000Z'],
    ['morgen früh um 7', '2026-12-13T06:00:00.000Z'],
    ['am 24.12. um 18 Uhr', '2026-12-24T17:00:00.000Z'],
    ['am 1.3. um 8', '2027-03-01T07:00:00.000Z'],
    ['am 24. Dezember 2027 um 8', '2027-12-24T07:00:00.000Z'],
    ['am Montag um 8', '2026-12-14T07:00:00.000Z'],
    ['nächsten Samstag um 8', '2026-12-19T07:00:00.000Z'],
    ['in 2 Stunden', '2026-12-12T11:00:00.000Z'],
    ['in einer halben Stunde', null],
    ['in 30 Minuten', '2026-12-12T09:30:00.000Z'],
    ['in 3 Tagen um 8', '2026-12-15T07:00:00.000Z'],
    // Summer time: two hours ahead of UTC.
    ['am 1.7.2027 um 8', '2027-07-01T06:00:00.000Z'],
    // 02:30 does not exist on that night, it moves forward.
    ['am 28.3.2027 um 2:30', '2027-03-28T01:30:00.000Z'],
    // 02:30 exists twice, the first one counts.
    ['am 31.10.2027 um 2:30', '2027-10-31T00:30:00.000Z'],
  ])('%s', (text, at) => {
    if (at) expect(parse(text)).toEqual({ at });
    else expect(() => parse(text)).toThrow();
  });
});

test.each([
  '',
  'irgendwann',
  'jeden Montag',
  'jeden Montag um 8 außer feiertags',
  'alle 2 Wochen um 8',
  'alle 7 Minuten',
  'alle 90 Minuten',
  'um 25 Uhr',
  'am 31.2. um 8',
  'heute um 9',
  'täglich um 8:00 und 9:30',
  'morgen um 8 bis 31.12.',
])('is rejected: %j', (text) => {
  expect(() => parse(text)).toThrow(
    expect.objectContaining({ code: 'schedule.not_understood' }) as Error,
  );
});
