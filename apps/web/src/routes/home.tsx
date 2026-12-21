import { Glyph, ProjectGlyph } from '../components/Glyph.tsx';
import { attention, workspaceQuery } from '../board/workspace.ts';
import { isWorking } from '../runs/format.ts';
import { WorkBadge } from '../components/home/Overview.tsx';
import { Overview } from '../components/home/Overview.tsx';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { defineRoute } from '../app/route.ts';
import { meQuery } from '../lib/auth.ts';
import { projectsQuery } from '../board/api.ts';

import type { ProjectSummary } from '../board/types.ts';
import { Button } from '../components/Button.tsx';
import { NewProjectDialog } from '../components/home/NewProjectDialog.tsx';
import { Panel } from '../components/Panel.tsx';
import { errorText } from '../lib/api.ts';

function Tile({ project }: { project: ProjectSummary }) {
  const { t } = useTranslation('workspace');
  const work = useQuery(workspaceQuery).data;
  const cards = work ? (work.byProject.get(project.id) ?? []) : undefined;
  const urgent = cards?.find(attention);
  const running = cards?.filter((c) => c.status && isWorking(c.status)).length;
  return (
    <Link to={'/projects/' + project.slug} className="ws-panel ws-tile">
      <div className="flex items-center gap-3">
        <ProjectGlyph slug={project.slug} />
        <h3 className="min-w-0 truncate">{project.name}</h3>
        <span className="ml-auto text-muted">
          <Glyph name="ArrowUpRight" />
        </span>
      </div>
      {project.description && (
        <p className="line-clamp-2 text-sm text-muted">{project.description}</p>
      )}
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
        {urgent && <WorkBadge card={urgent} />}
        {cards && !urgent && (
          <span>{cards.length ? t('cards', { count: cards.length }) : t('home:noCards')}</span>
        )}
        {!!running && t('active', { count: running })}
      </div>
    </Link>
  );
}

function Home() {
  const { t } = useTranslation('home');
  const projects = useQuery(projectsQuery);
  const admin = useQuery(meQuery).data?.role === 'owner';

  const [creating, setCreating] = useState(false);

  return (
    <div className="flex flex-col gap-4">
      {projects.data && <Overview projects={projects.data} />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-semibold tracking-tight">{t('title')}</h2>
        <Link to="/board" className="ml-auto mr-3 text-sm text-muted">
          {t('workspace:toBoard')}
        </Link>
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
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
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
