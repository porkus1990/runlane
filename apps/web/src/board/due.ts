/**
 * Due dates are compared as calendar days in the time zone of the browser: a card is overdue from
 * the day after its due date, never during that day. Day keys are built from local date parts, so
 * a day with 23 or 25 hours (daylight saving) counts as one day like any other.
 */

/** `YYYY-MM-DD` of the local calendar day. */
export function dayKey(date: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export type DueState = 'overdue' | 'today' | 'later';

export function dueState(dueAt: string, today: string): DueState {
  const day = dayKey(new Date(dueAt));
  return day < today ? 'overdue' : day === today ? 'today' : 'later';
}

/** The Sunday that ends the week (Monday first) of `today`. */
export function weekEnd(today: string): string {
  const [year, month, day] = today.split('-').map(Number) as [number, number, number];
  // Noon, and counted in calendar days: no clock change can move the date.
  const date = new Date(year, month - 1, day, 12);
  date.setDate(date.getDate() + ((7 - date.getDay()) % 7));
  return dayKey(date);
}

export const DUE_FILTERS = ['overdue', 'week'] as const;
export type DueFilter = (typeof DUE_FILTERS)[number];

/** "This week" runs from today to Sunday; what is already overdue has its own filter. */
export function dueMatches(dueAt: string, filter: DueFilter, today: string): boolean {
  const day = dayKey(new Date(dueAt));
  return filter === 'overdue' ? day < today : day >= today && day <= weekEnd(today);
}
