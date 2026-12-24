import { Button } from '../components/Button.tsx';
import { Glyph, ProjectGlyph } from '../components/Glyph.tsx';
import type { WorkCard } from '../board/workspace.ts';
import { inboxQuery, needsYou } from '../components/home/inbox.ts';
import { isWorking } from '../runs/format.ts';
import { Badge, Overview, WorkBadge } from '../components/home/Overview.tsx';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { defineRoute } from '../app/route.ts';
import { meQuery } from '../lib/auth.ts';
import { projectsQuery } from '../board/api.ts';

import type { ProjectSummary } from '../board/types.ts';
import { ArchivedProjects } from '../components/home/ArchivedProjects.tsx';
import { NewProjectDialog } from '../components/home/NewProjectDialog.tsx';
import { Panel } from '../components/Panel.tsx';
import { errorText } from '../lib/api.ts';

function Tile({
  project,
  index,
  cards,
}: {
  project: ProjectSummary;
  index: number;
  cards: WorkCard[] | undefined;
}) {
  const { t } = useTranslation('workspace');
  const urgent = cards?.find((c) => needsYou(c));
  const running = cards?.filter((c) => c.status && isWorking(c.status)).length;
  return (
    <Link to="/board" search={{ project: project.slug }} className="panel tile">
      <div className="between">
        <div className="flex">
          <ProjectGlyph index={index} />
          <strong role="heading" aria-level={3}>
            {project.name}
          </strong>
        </div>
        <Glyph name="ArrowUpRight" size={17} />
      </div>
      <div className="projfoot">
        {urgent ? (
          <WorkBadge card={urgent} />
        ) : (
          cards && <Badge text={t('current')} color="green" />
        )}
        {!!running && <span>{t('active', { count: running })}</span>}
      </div>
    </Link>
  );
}
function Home() {
  const { t } = useTranslation('home');
  const projects = useQuery(projectsQuery);
  const work = useQuery(inboxQuery).data;
  const admin = useQuery(meQuery).data?.role === 'owner';

  const [creating, setCreating] = useState(false);

  return (
    <>
      {projects.data && <Overview projects={projects.data} />}
      <div className="sectiontitle">
        <h2 aria-label={t('title')}>
          {admin ? (
            <>
              <span className="desktop-title">{t('title')}</span>
              <button
                className="mob"
                aria-label={t('new.button')}
                onClick={() => setCreating(true)}
              >
                {t('title')}
              </button>
            </>
          ) : (
            t('title')
          )}
        </h2>
        <Link className="quiet" to="/board">
          {t('workspace:toBoard')} <Glyph name="ArrowRight" size={15} />
        </Link>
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
      <div className="projectgrid">
        {projects.data?.map((project, index) => (
          <Tile
            index={index}
            key={project.id}
            project={project}
            cards={work ? (work.byProject.get(project.id) ?? []) : undefined}
          />
        ))}
      </div>
      {admin && <ArchivedProjects />}
      {creating && <NewProjectDialog onClose={() => setCreating(false)} />}
    </>
  );
}

export default defineRoute({
  path: '/',
  component: Home,
  nav: { labelKey: 'home:nav', order: 10 },
});
