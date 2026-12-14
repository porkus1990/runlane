import { afterEach, expect, test } from 'vitest';
import { formatDateTime, formatNumber, formatUsd } from './format.ts';
import i18next from './index.ts';

afterEach(() => i18next.changeLanguage('de').then(() => undefined));

test('formats with the active language, retaining an explicit time zone', async () => {
  const values = () => [
    formatNumber(1234.5),
    formatDateTime('2026-03-01T22:30:00Z', {
      dateStyle: 'short',
      timeStyle: 'short',
      timeZone: 'Europe/Berlin',
    }),
    formatUsd(0),
  ];
  await i18next.changeLanguage('de');
  expect(values()).toEqual(['1.234,5', '01.03.26, 23:30', '0,00\u00a0$']);
  await i18next.changeLanguage('en');
  expect(values()).toEqual(['1,234.5', '01/03/2026, 23:30', '$0.00']);
});

test('handles missing costs and invalid dates', () => {
  expect(formatUsd(undefined)).toBe('–');
  expect(formatUsd(null)).toBe('–');
  expect(formatDateTime('invalid')).toBe('–');
});
