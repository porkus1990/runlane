import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import type { ProjectSummary } from '../../board/types.ts';
import type { WorkCard } from '../../board/workspace.ts';
import { Glyph } from '../Glyph.tsx';

const SHOWN = 100;

/** Cards that only sit in a waiting or blocked column: collapsed, and never part of the count. */
export function WaitingList({
  cards,
  count,
  projects,
  from,
}: {
  cards: WorkCard[];
  count: number;
  projects: Map<string, ProjectSummary>;
  from: '/' | '/inbox';
}) {
  const { t } = useTranslation('workspace');
  const known = cards.filter((c) => projects.has(c.project_id));
  if (!known.length) return null;
  const rest = Math.max(count, known.length) - Math.min(known.length, SHOWN);
  return (
    <details className="panel waiting-list">
      <summary>
        <Glyph name="Clock3" size={16} />
        <span>{t('waiting')}</span>
        <b className="count">{Math.max(count, known.length)}</b>
      </summary>
      <p className="muted">{t('waitingIntro')}</p>
      {known.slice(0, SHOWN).map((c) => {
        const project = projects.get(c.project_id)!;
        return (
          <Link
            key={c.id}
            to={'/tasks/' + project.slug + '/' + c.ref}
            state={{ fromWorkspace: from }}
            className="row"
          >
            <div className="entry">
              <div className="kicker">
                <b>{t(c.role === 'blocked' ? 'blocked' : 'waiting')}</b> <span>·</span>{' '}
                {project.name} <span className="ref">{c.ref}</span>
              </div>
              <h3>{c.title}</h3>
              <div className="muted">{t('noDecision')}</div>
            </div>
          </Link>
        );
      })}
      {rest > 0 && <p className="muted">{t('waitingMore', { count: rest })}</p>}
    </details>
  );
}
