import { describe, expect, it } from 'vitest';
import { initialLanguage, storeLanguage } from './locale.ts';

describe('browser language', () => {
  it.each([
    [['de-DE'], 'de'],
    [['en-GB'], 'en'],
    [['fr', 'en-GB'], 'en'],
    [['fr'], 'de'],
    [[], 'de'],
  ])('chooses among supported browser languages (%j)', (browser, expected) => {
    expect(initialLanguage(browser)).toBe(expected);
  });

  it('uses the saved selection on reload', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    };
    storeLanguage('en', storage);
    expect(initialLanguage(['de-DE'], storage)).toBe('en');
  });

  it('still reads the selection saved under the old name and writes the new one', () => {
    const values = new Map<string, string>([['werkbank.language', 'en']]);
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
    };
    expect(initialLanguage(['de-DE'], storage)).toBe('en');
    storeLanguage('de', storage);
    expect(values.get('runlane.language')).toBe('de');
    // The new key wins over the old one.
    expect(initialLanguage(['en-GB'], storage)).toBe('de');
  });

  it('works when preferences are blocked', () => {
    const deny = () => {
      throw new Error('Storage disabled');
    };
    const storage = { getItem: deny, setItem: deny };
    expect(() => storeLanguage('de', storage)).not.toThrow();
    expect(initialLanguage(['en-GB'], storage)).toBe('en');
  });
});
