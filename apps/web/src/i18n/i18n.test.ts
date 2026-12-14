import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, vi } from 'vitest';
import { ApiRequestError, errorText } from '../lib/api.ts';
import { catalogProblems } from './catalog.ts';
import i18next, { resources } from './index.ts';

const serverSources = fileURLToPath(new URL('../../../server/src', import.meta.url));

test('every error code of the server has a text in both languages', () => {
  const codes = new Set<string>();
  for (const file of readdirSync(serverSources, { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
    const source = readFileSync(`${serverSources}/${file}`, 'utf8');
    for (const match of source.matchAll(
      /(?:AppError\(\s*\d+,|errorBody\()\s*'([a-z_]+\.[a-z_]+)'/g,
    )) {
      codes.add(match[1]!);
    }
  }
  expect(codes.size).toBeGreaterThan(5);
  for (const language of ['de', 'en']) {
    const missing = [...codes].filter((code) => {
      const [area, key] = code.split('.');
      return i18next.getResource(language, area!, `errors.${key}`) === undefined;
    });
    expect(missing, language).toEqual([]);
  }
});

test('both catalogs contain the same nonempty keys, plural forms and placeholders', () => {
  expect(catalogProblems(resources.de, resources.en)).toEqual([]);
});

test('parity checks detect missing keys and changed placeholders', () => {
  expect(
    catalogProblems(
      { sample: { item_one: '{{count}} item', item_other: '{{count}} items' } },
      { sample: { item_one: '{{value}} item' } },
    ),
  ).toEqual(['Placeholders differ: sample.item_one', 'Missing: sample.item_other']);
});

test('language changes update the document language without a reload', async () => {
  const page = { documentElement: { lang: 'de' } };
  vi.stubGlobal('document', page);
  try {
    await i18next.changeLanguage('en');
    expect(page.documentElement.lang).toBe('en');
    expect(i18next.t('nav.logout')).toBe('Sign out');
    await i18next.changeLanguage('de');
    expect(page.documentElement.lang).toBe('de');
    expect(i18next.t('nav.logout')).toBe('Abmelden');
  } finally {
    vi.unstubAllGlobals();
  }
});

test('uses localized errors and a neutral fallback with a valid code', () => {
  const t = i18next.getFixedT('en');
  expect(errorText(t, new ApiRequestError(0, 'common.network'))).toBe('The server is unreachable.');
  expect(errorText(t, new ApiRequestError(500, 'sample.unknown_failure'))).toBe(
    'Something went wrong (sample.unknown_failure).',
  );
  expect(errorText(t, new ApiRequestError(500, 'Unexpected private text'))).toBe('Unknown error.');
});
