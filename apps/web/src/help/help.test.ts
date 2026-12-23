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

const repository = import.meta.glob(
  ['../../../../docs/**/*.md', '../../../../deploy/**/*', '../../../../docker-compose*.yml'],
  { query: '?url' },
);

it('names only repository files that exist', () => {
  const known = new Set(Object.keys(repository).map((path) => path.replace('../../../../', '')));
  for (const topic of [...topics, ...englishTopics])
    for (const [file] of topic.text.matchAll(
      /\b(docs\/[\w./-]+\.md|deploy\/[\w./-]+\.\w+|docker-compose[\w.-]*\.yml)\b/g,
    ))
      expect(known, `${topic.id}: ${file}`).toContain(file);
});

/** Headings, list items, table rows and code blocks: a rough measure of the same content. */
const outline = (text: string) => ({
  headings: text.match(/^#{2,3} /gm)?.length ?? 0,
  items: text.match(/^(- |\d+\. |\|)/gm)?.length ?? 0,
  code: text.match(/^```/gm)?.length ?? 0,
});

it('gives English readers the same sections, steps and commands as German ones', () => {
  for (const [index, topic] of topics.entries())
    expect(outline(englishTopics[index]!.text), topic.id).toEqual(outline(topic.text));
});

it('explains the newer safeguards', () => {
  for (const entries of [topics, englishTopics]) {
    const all = entries.map((topic) => topic.text).join('\n');
    for (const needle of [
      'RUNLANE_SESSION_IDLE_MINUTES',
      'RUNLANE_TOKEN_MAX_DAYS',
      'RUNLANE_RETENTION_PLUGIN_CALLS_DAYS',
      'RUNLANE_RETENTION_RUNS_DAYS',
      '/help/abgleich',
    ])
      expect(all, needle).toContain(needle);
  }
});

it('keeps stable topic URLs across languages and falls back per topic', () => {
  const ids = (entries: typeof topics) => entries.map(({ id }) => id);
  expect(ids(englishTopics)).toEqual(ids(topics));
  expect(ids(getTopics('en-GB'))).toEqual(ids(getTopics('de-DE')));
  expect(getTopics('fr-FR')).toBe(topics);
  expect(getTopics('en', englishTopics.slice(1))[0]).toBe(topics[0]);
  expect(getTopics('en')[1]).toBe(englishTopics[1]);
});
