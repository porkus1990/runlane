import { describe, expect, it } from 'vitest';
import { englishTopics, getTopics, topics } from './index.ts';

const routes = import.meta.glob<string>('../routes/*.tsx', {
  eager: true,
  query: '?raw',
  import: 'default',
});
/** First segment of every page, e.g. `settings`. */
const authRoutes = import.meta.glob<string>('../app/router.tsx', {
  eager: true,
  query: '?raw',
  import: 'default',
});
const pages = new Set(
  [...Object.values(routes), ...Object.values(authRoutes)].flatMap((source) =>
    [...source.matchAll(/path: '\/([a-z-]*)/g)].map((match) => match[1]),
  ),
);

describe('help pages', () => {
  it('have an id, a title and a text', () => {
    expect(topics.length).toBeGreaterThan(5);
    for (const topic of [...topics, ...englishTopics]) {
      expect(topic.id).toMatch(/^[a-z-]+$/);
      expect(topic.title).not.toBe('');
      expect(topic.text).not.toBe('');
    }
  });

  it('link only to pages and topics that exist', () => {
    const ids = new Set(topics.map((topic) => topic.id));
    for (const topic of [...topics, ...englishTopics]) {
      for (const [, path = ''] of topic.text.matchAll(/\]\((\/[^)]*)\)/g)) {
        const [, page = '', id] = path.split('/');
        expect(pages, `${topic.id}: ${path}`).toContain(page);
        if (page === 'help' && id) expect(ids, `${topic.id}: ${path}`).toContain(id);
      }
    }
  });
});

it('keeps stable topic URLs across languages and falls back per topic', () => {
  const ids = (entries: typeof topics) => entries.map(({ id }) => id);
  expect(ids(englishTopics)).toEqual(ids(topics));
  expect(ids(getTopics('en-GB'))).toEqual(ids(getTopics('de-DE')));
  expect(getTopics('fr-FR')).toBe(topics);
  expect(getTopics('en', englishTopics.slice(1))[0]).toBe(topics[0]);
  expect(getTopics('en')[1]).toBe(englishTopics[1]);
});
