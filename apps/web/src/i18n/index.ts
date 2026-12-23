/**
 * One JSON file per language and area (`de/<area>.json`), picked up automatically, so a new area
 * never touches a shared list. A production build loads only the chosen language (and the other one
 * on switching); the text is there before the first render, so nothing flickers.
 */
import i18next, { type Resource, type ResourceLanguage } from 'i18next';
import { initReactI18next } from 'react-i18next';
import { catalogProblems } from './catalog.ts';
import { initialLanguage, normalizeLanguage, type Language } from './locale.ts';

const loaders = { de: () => import('./de.ts'), en: () => import('./en.ts') };

export const resources: Resource = {};

export async function loadLanguage(language: Language): Promise<void> {
  if (resources[language]) return;
  const areas = (await loaders[language]()).default as ResourceLanguage;
  if (!i18next.isInitialized) {
    resources[language] = areas;
    return;
  }
  for (const [area, content] of Object.entries(areas))
    i18next.addResourceBundle(language, area, content);
}

// Development and tests need both, for the parity check below.
if (!import.meta.env.PROD) await Promise.all([loadLanguage('de'), loadLanguage('en')]);

export const englishReady: boolean = import.meta.env.PROD
  ? import.meta.env.CATALOGS_MATCH === true
  : catalogProblems(resources.de, resources.en).length === 0;
const language = englishReady ? initialLanguage() : 'de';
await loadLanguage(language);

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
