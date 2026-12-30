import { Link, useParams } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Glyph } from '../components/Glyph.tsx';
import { Panel } from '../components/Panel.tsx';
import { safeUrl } from '../lib/safe-url.ts';
import { getTopics } from '../help/index.ts';
import '../styles/operations.css';

const topicIcons: Record<string, string> = {
  start: 'Rocket',
  betrieb: 'CloudCog',
  github: 'GitBranch',
  claude: 'Bot',
  runner: 'Cpu',
  google: 'PlugZap',
  zeitplan: 'CalendarDays',
  import: 'FolderOpen',
  freigaben: 'ListChecks',
  sicherheit: 'ShieldCheck',
  plugins: 'Blocks',
  benachrichtigungen: 'Bell',
  codex: 'SquareTerminal',
  automatik: 'Zap',
};

/** Links within the app stay in the tab; everything else opens a new one. */
export function HelpText({ text }: { text: string }) {
  return (
    <div className="markdown min-w-0">
      <Markdown
        remarkPlugins={[remarkGfm]}
        urlTransform={safeUrl}
        components={{
          a: ({ node: _node, href = '', children }) =>
            href.startsWith('/') && !href.startsWith('//') ? (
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

export default function Help() {
  const { t, i18n } = useTranslation('help');
  const topics = getTopics(i18n.language);
  const { topic: id } = useParams({ strict: false }) as { topic?: string };
  const current = topics.find((topic) => topic.id === id) ?? topics[0]!;
  const active = useRef<HTMLAnchorElement>(null);

  // Keep the selected topic in view inside the mobile strip, including deep links.
  useEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [current.id]);

  return (
    <div className="ops-page help-layout">
      <nav aria-label={t('topics')} className="help-topics">
        <p>{t('topics')}</p>
        <ul>
          {topics.map((topic) => (
            <li key={topic.id}>
              <Link
                ref={topic === current ? active : undefined}
                to={`/help/${topic.id}`}
                aria-current={topic === current ? 'page' : undefined}
              >
                <Glyph name={topicIcons[topic.id] ?? 'BookOpen'} size={16} />
                <span>{topic.title}</span>
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <Panel className="help-article min-w-0">
        <h1 className="ops-title">{current.title}</h1>
        <HelpText text={current.text} />
      </Panel>
    </div>
  );
}
