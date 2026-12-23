import { expect, test } from 'vitest';
import { LONG_TITLE, shortTitle } from './short-title.ts';

test('short titles stay as they are', () => {
  expect(shortTitle(' README ausbauen ')).toBe('README ausbauen');
});

test('long titles are cut at a sentence or a word', () => {
  const sentence = 'Die Anmeldung schlägt fehl. ' + 'Weitere Einzelheiten dazu '.repeat(5);
  expect(shortTitle(sentence)).toBe('Die Anmeldung schlägt fehl');
  const words = shortTitle('Wort '.repeat(60));
  expect(words.length).toBeLessThanOrEqual(LONG_TITLE);
  expect(words.endsWith('Wort…')).toBe(true);
  expect(shortTitle('x'.repeat(200)).length).toBe(LONG_TITLE);
});
