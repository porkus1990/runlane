export const languages = ['de', 'en'] as const;
export type Language = (typeof languages)[number];
const preferenceKey = 'werkbank.language';

export function normalizeLanguage(value: string | null | undefined): Language | undefined {
  const language = value?.toLowerCase().split('-')[0];
  return languages.find((supported) => supported === language);
}

type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function initialLanguage(
  browserLanguages: readonly string[] = globalThis.navigator?.languages ?? [],
  storage?: PreferenceStorage,
): Language {
  try {
    const saved = normalizeLanguage((storage ?? globalThis.localStorage)?.getItem(preferenceKey));
    if (saved) return saved;
  } catch {
    // Storage can be blocked by browser privacy settings.
  }
  for (const candidate of browserLanguages) {
    const language = normalizeLanguage(candidate);
    if (language) return language;
  }
  return 'de';
}

export function storeLanguage(language: Language, storage?: PreferenceStorage) {
  try {
    (storage ?? globalThis.localStorage)?.setItem(preferenceKey, language);
  } catch {
    // The selection still applies to the current page.
  }
}
