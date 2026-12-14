import { activeLanguage } from './index.ts';

const locale = () => (activeLanguage() === 'en' ? 'en-GB' : 'de-DE');

export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(locale(), options).format(value);
}

export function formatDateTime(
  value: string | number | Date,
  options: Intl.DateTimeFormatOptions = { dateStyle: 'short', timeStyle: 'short' },
): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '–'
    : new Intl.DateTimeFormat(locale(), options).format(date);
}

export function formatUsd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '–';
  return formatNumber(value, {
    style: 'currency',
    currency: 'USD',
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
}
