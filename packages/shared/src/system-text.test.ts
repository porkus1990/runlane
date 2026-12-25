import { describe, expect, test } from 'vitest';
import { SYSTEM_CATALOG } from './system-catalog.ts';
import { parseSystemText, renderSystemText, systemLog, type CatalogEntry } from './system-text.ts';

const placeholders = (template: string) =>
  [...new Set([...template.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]!))].sort();

describe('the catalog', () => {
  test('every code has both languages with exactly the same placeholders, all declared', () => {
    for (const [code, value] of Object.entries(SYSTEM_CATALOG)) {
      const entry = value as CatalogEntry;
      expect(entry.de.trim(), code).not.toBe('');
      expect(entry.en.trim(), code).not.toBe('');
      expect(placeholders(entry.en), code).toEqual(placeholders(entry.de));
      expect(Object.keys(entry.params ?? {}).sort(), code).toEqual(placeholders(entry.de));
    }
  });
});

describe('stored codes', () => {
  test('unknown codes, unknown parameters and wrong types are refused', () => {
    expect(parseSystemText({ code: 'no.such_code' })).toBeNull();
    expect(parseSystemText({ code: 'log.setup', params: { command: 'x', extra: 1 } })).toBeNull();
    expect(parseSystemText({ code: 'log.setup', params: { command: { a: 1 } } })).toBeNull();
    expect(parseSystemText(null)).toBeNull();
    expect(parseSystemText('log.setup')).toBeNull();
  });

  test('long values are cut', () => {
    const value = parseSystemText({ code: 'log.setup', params: { command: 'x'.repeat(100_000) } });
    expect(JSON.stringify(value).length).toBeLessThan(5000);
  });

  test('parameters are words, never templates', () => {
    const value = parseSystemText({ code: 'log.setup', params: { command: '{{command}} **x**' } })!;
    expect(renderSystemText('en', value)).toContain('{{command}} **x**');
  });

  test('a log line keeps the German words for older readers', () => {
    const { payload } = systemLog('info', 'log.no_changes');
    expect(payload).toEqual({
      level: 'info',
      message: 'Keine Änderungen, es wird nichts gepusht.',
      code: 'log.no_changes',
    });
  });
});
