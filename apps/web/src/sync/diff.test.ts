import { describe, expect, test } from 'vitest';
import { diffSegments, isLong } from './diff.ts';

const marked = (parts: { text: string; changed: boolean }[]) =>
  parts.filter((p) => p.changed).map((p) => p.text);

describe('diffSegments', () => {
  test('marks only the changed words and keeps the whole text', () => {
    const before = 'one two three\nfour five six';
    const after = 'one 2 three\nfour five six seven';
    const diff = diffSegments(before, after);
    expect(marked(diff.before)).toEqual(['two']);
    expect(marked(diff.after).map((text) => text.trim())).toEqual(['2', 'seven']);
    expect(diff.before.map((p) => p.text).join('')).toBe(before);
    expect(diff.after.map((p) => p.text).join('')).toBe(after);
  });
  test('equal and empty texts', () => {
    expect(marked(diffSegments('a b', 'a b').after)).toEqual([]);
    expect(diffSegments('', 'new').after).toEqual([{ text: 'new', changed: true }]);
    expect(diffSegments('', '').before).toEqual([]);
  });
  test('a huge rewrite is marked as a whole without comparing every word', () => {
    const before = Array.from({ length: 3000 }, (_, i) => `a${i}`).join(' ');
    const after = Array.from({ length: 3000 }, (_, i) => `b${i}`).join(' ');
    expect(
      diffSegments(before, after)
        .after.map((p) => p.text)
        .join(''),
    ).toBe(after);
    expect(marked(diffSegments(before, after).after).length).toBeGreaterThan(0);
  });
  test('long means long or multi-line', () => {
    expect(isLong(null)).toBe(false);
    expect(isLong('short')).toBe(false);
    expect(isLong('a\nb')).toBe(true);
    expect(isLong('x'.repeat(81))).toBe(true);
  });
});
