import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { dueState } from '../../board/due.ts';
import { useToday } from '../../board/today.ts';
import type { ProjectSummary } from '../../board/types.ts';
import type { WorkCard } from '../../board/workspace.ts';
import { DueBadge } from '../board/DueBadge.tsx';
import { Glyph } from '../Glyph.tsx';

const SHOWN = 20;

/** Unfinished cards past their date, apart from "needs you": no decision is asked for. */
export function OverdueList({
  cards,
  projects,
}: {
  cards: WorkCard[];
  projects: Map<string, ProjectSummary>;
}) {
  const { t } = useTranslation('workspace');
  const today = useToday();
  const overdue = cards
    .filter(
      (c) => c.due_at && projects.has(c.project_id) && dueState(c.due_at, today) === 'overdue',
    )
    .sort((a, b) => a.due_at!.localeCompare(b.due_at!));
  if (!overdue.length) return null;
  return (
    <section aria-labelledby="overdue-title">
      <div className="sectiontitle">
        <h2 id="overdue-title">
          {t('overdue.title')} <b className="count">{overdue.length}</b>
        </h2>
      </div>
      <div className="panel">
        {overdue.slice(0, SHOWN).map((c) => {
          const project = projects.get(c.project_id)!;
          return (
            <Link
              key={c.id}
              to={'/tasks/' + project.slug + '/' + c.ref}
              state={{ fromWorkspace: '/' }}
              className="row"
            >
              <div className="signal red">
                <Glyph name="Clock3" size={21} />
              </div>
              <div className="entry">
                <div className="kicker">
                  <DueBadge dueAt={c.due_at!} done={false} /> <span>·</span> {project.name}{' '}
                  <span className="ref">{c.ref}</span>
                </div>
                <h3>{c.title}</h3>
              </div>
              <span className="go">
                {t('openCard')}
                <Glyph name="ArrowRight" size={15} />
              </span>
            </Link>
          );
        })}
        {overdue.length > SHOWN && (
          <p className="empty">{t('overdue.more', { count: overdue.length - SHOWN })}</p>
        )}
      </div>
    </section>
  );
}
