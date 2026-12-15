import { NewTask } from '../components/home/NewTask.tsx';
import { Overview } from '../components/home/Overview.tsx';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { COLUMN_ROLES } from '@werkbank/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { defineRoute } from '../app/route.ts';
import { meQuery } from '../lib/auth.ts';
import { projectsQuery } from '../board/api.ts';
import { useLiveBoard } from '../board/live.ts';
import type { ProjectSummary } from '../board/types.ts';
import { Button } from '../components/Button.tsx';
import { NewProjectDialog } from '../components/home/NewProjectDialog.tsx';
import { Panel } from '../components/Panel.tsx';
import { errorText } from '../lib/api.ts';

/** Traffic light of a project: blocked is red, waiting for the owner yellow, else green. */
function health({ card_counts }: ProjectSummary) {
  if (card_counts.blocked) return { key: 'blocked', colour: 'bg-danger' };
  if (card_counts.waiting) return { key: 'waiting', colour: 'bg-warning' };
  return { key: 'ok', colour: 'bg-success' };
}

function Tile({ project }: { project: ProjectSummary }) {
  const { t } = useTranslation('home');
  const state = health(project);
  // In the order of a board, from ideas to done.
  const counts = COLUMN_ROLES.flatMap((role) => {
    const count = project.card_counts[role];
    return count ? [[role, count] as const] : [];
  });
  return (
    <Link
      to={`/projects/${project.slug}`}
      className="flex flex-col gap-2 rounded-panel border border-border bg-surface p-4 hover:border-accent"
    >
      <span className="flex items-center gap-2">
        <span
          role="img"
          aria-label={t(`state.${state.key}`)}
          title={t(`state.${state.key}`)}
          className={`size-3 shrink-0 rounded-full ${state.colour}`}
        />
        <h2 className="min-w-0 truncate font-semibold">{project.name}</h2>
        <span className="ml-auto max-w-1/2 truncate font-mono text-xs text-muted">
          {project.slug.toUpperCase()}
        </span>
      </span>
      {project.description && (
        <p className="line-clamp-2 text-sm text-muted">{project.description}</p>
      )}
      <p className="text-sm text-muted">
        {counts.length
          ? counts.map(([role, count]) => `${t(`board:role.${role}`)}: ${count}`).join(' · ')
          : t('noCards')}
      </p>
    </Link>
  );
}

function Home() {
  const { t } = useTranslation('home');
  const projects = useQuery(projectsQuery);
  const admin = useQuery(meQuery).data?.role === 'owner';

  const [task, setTask] = useState(false);
  const [creating, setCreating] = useState(false);
  useLiveBoard();

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">{t('desk.title')}</h1>
        {admin && !!projects.data?.length && (
          <Button onClick={() => setTask(true)}>{t('desk.task')}</Button>
        )}
      </div>
      {task && projects.data && <NewTask projects={projects.data} close={() => setTask(false)} />}
      {admin && projects.data && <Overview projects={projects.data} />}
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-semibold">{t('title')}</h2>
        {admin && (
          <Button variant="secondary" onClick={() => setCreating(true)}>
            {t('new.button')}
          </Button>
        )}
      </div>

      {projects.error && (
        <p role="alert" className="text-danger">
          {errorText(t, projects.error)}
        </p>
      )}
      {!admin && projects.data?.length === 0 && <p>{t('empty.member')}</p>}
      {admin && projects.data?.length === 0 && (
        <Panel className="text-center">
          <h2 className="font-medium">{t('empty.title')}</h2>
          <p className="text-muted">{t('empty.text')}</p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Link
              to="/demo"
              className="rounded-control bg-accent px-4 py-2 font-medium text-accent-text"
            >
              {t('empty.demo')}
            </Link>
            <Button variant="secondary" onClick={() => setCreating(true)}>
              {t('empty.create')}
            </Button>
            <Link to="/welcome" className="rounded-control border border-border px-4 py-2">
              {t('empty.setup')}
            </Link>
          </div>
        </Panel>
      )}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {projects.data?.map((project) => (
          <Tile key={project.id} project={project} />
        ))}
      </div>
      {creating && <NewProjectDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

export default defineRoute({
  path: '/',
  component: Home,
  nav: { labelKey: 'home:nav', order: 10 },
});
