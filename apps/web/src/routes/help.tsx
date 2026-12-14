import { Link, useParams } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { defineRoute } from '../app/route.ts';
import { Panel } from '../components/Panel.tsx';
import { getTopics } from '../help/index.ts';

/** Links within the app stay in the tab; everything else opens a new one. */
export function HelpText({ text }: { text: string }) {
  return (
    <div className="markdown min-w-0">
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _node, href = '', children }) =>
            href.startsWith('/') ? (
              <Link to={href}>{children}</Link>
            ) : (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}

function Help() {
  const { t, i18n } = useTranslation('help');
  const topics = getTopics(i18n.language);
  const { topic: id } = useParams({ strict: false }) as { topic?: string };
  const current = topics.find((topic) => topic.id === id) ?? topics[0]!;

  return (
    <div className="flex flex-col gap-4 md:flex-row md:items-start">
      <nav aria-label={t('topics')} className="md:w-60 md:shrink-0">
        <ul className="flex flex-wrap gap-1 md:flex-col">
          {topics.map((topic) => (
            <li key={topic.id}>
              <Link
                to={`/help/${topic.id}`}
                aria-current={topic === current ? 'page' : undefined}
                className={`flex min-h-11 items-center rounded-control border border-border px-3 text-sm md:border-transparent ${
                  topic === current ? 'bg-surface-2 font-medium' : 'hover:bg-surface-2'
                }`}
              >
                {topic.title}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <Panel className="flex min-w-0 flex-1 flex-col gap-3">
        <h1 className="text-2xl font-semibold">{current.title}</h1>
        <HelpText text={current.text} />
      </Panel>
    </div>
  );
}

export default defineRoute({
  path: '/help/{-$topic}',
  component: Help,
  nav: { labelKey: 'help:nav', order: 95 },
});
