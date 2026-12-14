import { normalizeLanguage } from '../i18n/locale.ts';

const files = import.meta.glob<string>('./*/*.md', {
  eager: true,
  query: '?raw',
  import: 'default',
});

export interface HelpTopic {
  id: string;
  title: string;
  /** Text without the title line. */
  text: string;
}

function readTopics(language: string): HelpTopic[] {
  return Object.entries(files)
    .filter(([path]) => path.startsWith(`./${language}/`))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, content]) => {
      const [first = '', ...rest] = content.split('\n');
      return {
        id: path.replace(/^.*\/\d+-|\.md$/g, ''),
        title: first.replace(/^#\s*/, '').trim(),
        text: rest.join('\n').trim(),
      };
    });
}

export const topics = readTopics('de');
export const englishTopics = readTopics('en');

export function getTopics(language: string, translations = englishTopics): HelpTopic[] {
  if (normalizeLanguage(language) !== 'en') return topics;
  const byId = new Map(translations.map((topic) => [topic.id, topic]));
  return topics.map((topic) => byId.get(topic.id) ?? topic);
}
