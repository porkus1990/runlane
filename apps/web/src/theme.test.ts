import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('../public/theme.js', import.meta.url), 'utf8');

/** Runs public/theme.js against a minimal browser. */
function run({ dark = false, stored = null as string | null, blocked = false } = {}) {
  const listeners = new Map<string, (event: unknown) => void>();
  const root = { dataset: {} as Record<string, string> };
  const meta = new Map<string, string>();
  const data = new Map<string, string>(stored === null ? [] : [['runlane.theme', stored]]);
  const system = {
    matches: dark,
    addEventListener: (_: string, listener: () => void) => listeners.set('system', listener),
  };
  const check = () => {
    if (blocked) throw new Error('blocked');
  };
  const window = {
    matchMedia: () => system,
    addEventListener: (type: string, listener: (event: unknown) => void) =>
      listeners.set(type, listener),
    localStorage: {
      getItem: (key: string) => (check(), data.get(key) ?? null),
      setItem: (key: string, value: string) => (check(), data.set(key, value)),
    },
  };
  const document = {
    documentElement: root,
    querySelector: (selector: string) => ({
      setAttribute: (_: string, value: string) => meta.set(selector, value),
    }),
  };
  new Function('window', 'document', source)(window, document);
  return {
    theme: () => root.dataset['theme'],
    choice: () => root.dataset['themeChoice'],
    themeColor: () => meta.get('meta[name="theme-color"]'),
    data,
    choose: (detail: string) => listeners.get('runlane:theme')!({ detail }),
    systemDark: (value: boolean) => {
      system.matches = value;
      listeners.get('system')!(undefined);
    },
    otherTab: (value: string) => {
      data.set('runlane.theme', value);
      listeners.get('storage')!({ key: 'runlane.theme' });
    },
  };
}

describe('theme.js', () => {
  it('follows the system by default, also when it changes', () => {
    const page = run({ dark: true });
    expect([page.theme(), page.choice()]).toEqual(['dark', 'system']);
    expect(page.themeColor()).toBe('#171614');
    page.systemDark(false);
    expect(page.theme()).toBe('light');
    expect(page.themeColor()).toBe('#fcfcfa');
  });

  it('stores a choice, which then wins over the system', () => {
    const page = run({ dark: false });
    page.choose('dark');
    expect(page.theme()).toBe('dark');
    expect(page.data.get('runlane.theme')).toBe('dark');
    page.systemDark(false);
    expect(page.theme()).toBe('dark');
    page.choose('system');
    expect(page.theme()).toBe('light');
  });

  it('applies the stored choice on load and follows another tab', () => {
    const page = run({ dark: true, stored: 'light' });
    expect(page.theme()).toBe('light');
    page.otherTab('dark');
    expect(page.theme()).toBe('dark');
  });

  it('ignores unknown values and works without storage', () => {
    expect(run({ stored: 'blue' }).choice()).toBe('system');
    const page = run({ blocked: true });
    expect(page.theme()).toBe('light');
    page.choose('dark');
    expect(page.theme()).toBe('dark');
  });

  it('uses the page backgrounds of the stylesheet', () => {
    const tokens = readFileSync(new URL('./styles/tokens.css', import.meta.url), 'utf8');
    for (const [, value] of tokens.matchAll(/--bg: (#[0-9a-f]{6});/g))
      expect(source).toContain(value);
  });
});
