/**
 * One JSON file per language and area (`de/<area>.json`); the file name is the namespace. Files are
 * picked up automatically, so a new area never touches a shared list. German is the fallback.
 */
import i18next, { type Resource } from 'i18next';
import { initReactI18next } from 'react-i18next';
import { catalogProblems } from './catalog.ts';
import { initialLanguage, normalizeLanguage, type Language } from './locale.ts';

const files = import.meta.glob<Record<string, unknown>>('./*/*.json', {
  eager: true,
  import: 'default',
});

export const resources: Resource = {};
for (const [path, content] of Object.entries(files)) {
  const [, language = '', area = ''] = /^\.\/([^/]+)\/(.+)\.json$/.exec(path) ?? [];
  (resources[language] ??= {})[area] = content;
}

export const englishReady: boolean = import.meta.env.PROD
  ? import.meta.env.CATALOGS_MATCH === true
  : catalogProblems(resources.de, resources.en).length === 0;
const language = englishReady ? initialLanguage() : 'de';
function updateDocumentLanguage(value: string) {
  if (globalThis.document) document.documentElement.lang = normalizeLanguage(value) ?? 'de';
}

updateDocumentLanguage(language);
i18next.on('languageChanged', updateDocumentLanguage);

export function activeLanguage(): Language {
  return normalizeLanguage(i18next.resolvedLanguage ?? i18next.language) ?? 'de';
}

void i18next.use(initReactI18next).init({
  resources,
  lng: language,
  supportedLngs: englishReady ? ['de', 'en'] : ['de'],
  fallbackLng: 'de',
  defaultNS: 'common',
  interpolation: { escapeValue: false },
});

export default i18next;
