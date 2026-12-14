import { expect, test } from 'vitest';
import { slugify } from './slug.ts';

test('names become valid slugs', () => {
  expect(slugify('Über Größe & Café!')).toBe('ueber-groesse-cafe');
  expect(slugify('2 Räder')).toBe('raeder');
  expect(slugify(`${'a'.repeat(39)} b`)).toBe('a'.repeat(39));
});
