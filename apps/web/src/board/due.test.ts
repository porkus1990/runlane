import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { dayKey, dueMatches, dueState, weekEnd } from './due.ts';

const before = process.env['TZ'];
beforeAll(() => void (process.env['TZ'] = 'Europe/Berlin'));
afterAll(() => {
  if (before === undefined) delete process.env['TZ'];
  else process.env['TZ'] = before;
});

/** The local day of a moment, as the board computes "today". */
const at = (iso: string) => dayKey(new Date(iso));

describe('overdue starts with the next local day', () => {
  test('due today is not overdue, not even after its time', () => {
    const due = '2026-12-28T08:00:00.000Z';
    expect(dueState(due, at('2026-12-28T22:59:59.000Z'))).toBe('today');
    expect(dueState(due, at('2026-12-28T23:00:00.000Z'))).toBe('overdue');
    expect(dueState(due, at('2026-12-27T12:00:00.000Z'))).toBe('later');
  });

  test('the local day counts, not the UTC day', () => {
    // 00:30 in Berlin on the 29th, still the 28th in UTC.
    expect(dueState('2026-12-28T23:30:00.000Z', at('2026-12-29T12:00:00.000Z'))).toBe('today');
  });

  test('across both clock changes', () => {
    // 29 March 2026 has 23 hours: midnight after it is 22:00 UTC.
    const spring = '2026-03-28T23:30:00.000Z';
    expect(dueState(spring, at('2026-03-29T21:59:59.000Z'))).toBe('today');
    expect(dueState(spring, at('2026-03-29T22:00:00.000Z'))).toBe('overdue');
    // 25 October 2026 has 25 hours: it lasts until 23:00 UTC.
    const autumn = '2026-10-24T22:30:00.000Z';
    expect(dueState(autumn, at('2026-10-25T22:59:59.000Z'))).toBe('today');
    expect(dueState(autumn, at('2026-10-25T23:00:00.000Z'))).toBe('overdue');
  });
});

describe('this week', () => {
  test('ends on Sunday, also over a clock change and a new year', () => {
    expect(weekEnd('2026-03-23')).toBe('2026-03-29');
    expect(weekEnd('2026-03-29')).toBe('2026-03-29');
    expect(weekEnd('2026-10-19')).toBe('2026-10-25');
    expect(weekEnd('2026-12-31')).toBe('2027-01-03');
  });

  test('covers today to Sunday and leaves out what is overdue', () => {
    const today = '2026-10-21';
    const match = (iso: string) => dueMatches(iso, 'week', today);
    expect(match('2026-10-20T10:00:00.000Z')).toBe(false);
    expect(match('2026-10-21T10:00:00.000Z')).toBe(true);
    expect(match('2026-10-25T22:30:00.000Z')).toBe(true);
    expect(match('2026-10-25T23:00:00.000Z')).toBe(false);
    expect(dueMatches('2026-10-20T10:00:00.000Z', 'overdue', today)).toBe(true);
    expect(dueMatches('2026-10-21T00:00:00.000Z', 'overdue', today)).toBe(false);
  });
});
