import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch, useLocation, useRouter } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { lazy, Suspense, useState } from 'react';
import { NewTask } from '../components/home/NewTask.tsx';
import { meQuery } from '../lib/auth.ts';
import { defineRoute } from '../app/route.ts';
import { projectsQuery } from '../board/api.ts';
import { workspaceQuery, lane } from '../board/workspace.ts';
import { Badge, WorkBadge } from '../components/home/Overview.tsx';
import { Glyph, ProjectGlyph } from '../components/Glyph.tsx';
import { errorText } from '../lib/api.ts';
import { StaleBanner } from '../components/StaleBanner.tsx';
import { isPractice } from '../lib/practice.ts';
const TaskDrawer = lazy(() => import('../components/card/TaskDrawer.tsx'));
const lanes = ['open', 'running', 'attention', 'done'] as const;
function Workspace() {
  const { t } = useTranslation('workspace');
  const [adding, setAdding] = useState(false);
  const owner = useQuery(meQuery).data?.role === 'owner';
  const navigate = useNavigate();
  const search = useSearch({ strict: false });
  const selection = search['project'];
  const ticket = search['ticket'];
  const slug = search['ticketProject'];
  const router = useRouter();
  const stacked = useLocation({ select: (l) => l.state.boardOverlay });
  const projects = useQuery(projectsQuery);
  const items = useQuery(workspaceQuery);
  const failure = projects.error ?? items.error;
  const byId = new Map(projects.data?.map((p) => [p.id, p]));
  const filter = projects.data?.find((p) => p.slug === selection)?.id ?? '';
  const cards = items.data?.cards.filter(
    (c) => byId.has(c.project_id) && (!filter || c.project_id === filter),
  );
  const target = (project: string, ref: string) => ({
    ...(selection && { project: selection }),
    ticketProject: project,
    ticket: ref,
  });
  const open = (ref: string) => {
    const row = cards?.find((c) => c.ref === ref);
    const project = row ? byId.get(row.project_id)?.slug : slug;
    if (typeof project === 'string')
      void navigate({
        to: '/board',
        search: target(project, ref),
        resetScroll: false,
        replace: true,
        state: { boardOverlay: stacked },
      });
  };
  const close = () => {
    if (stacked && router.history.canGoBack()) router.history.back();
    else
      void navigate({
        to: '/board',
        search: selection ? { project: selection } : {},
        replace: true,
        resetScroll: false,
      });
  };
  return (
    <>
      <div className="between pagetitle">
        <h1>
          {filter ? (
            <Link
              className="board-tools-link"
              to={'/projects/' + byId.get(filter)!.slug}
              title={t('planning:board') + ' · ' + byId.get(filter)!.name}
            >
              {t('board')}
            </Link>
          ) : (
            t('board')
          )}
        </h1>
        <select
          style={{ maxWidth: '60%' }}
          aria-label={t('home:desk.project')}
          value={filter}
          onChange={(e) => {
            const slug = byId.get(e.target.value)?.slug;
            void navigate({ to: '/board', replace: true, search: slug ? { project: slug } : {} });
          }}
        >
          <option value="">{t('allProjects')}</option>
          {projects.data?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      {failure && cards && (
        <StaleBanner
          error={failure}
          readAgain={() => {
            void projects.refetch();
            void items.refetch();
          }}
        />
      )}
      {!cards || projects.isPending ? (
        failure ? (
          <p role="alert">{errorText(t, failure)}</p>
        ) : (
          <p>{t('common:loading')}</p>
        )
      ) : (
        <div className="lanes">
          {lanes.map((name) => {
            const matches = cards.filter((c) => lane(c) === name);
            return (
              <section key={name} className="lane">
                <h3>
                  <Badge
                    text={t(name)}
                    color={
                      { open: 'gray', running: 'blue', attention: 'amber', done: 'green' }[name]
                    }
                  />
                  <em>{matches.length}</em>
                </h3>
                {matches.map((c) => (
                  <Link
                    className="panel ticket"
                    key={c.id}
                    data-selected={ticket === c.ref || undefined}
                    aria-haspopup={isPractice ? undefined : 'dialog'}
                    resetScroll={isPractice}
                    state={isPractice ? { fromWorkspace: '/board' } : { boardOverlay: true }}
                    to={
                      isPractice ? '/tasks/' + byId.get(c.project_id)!.slug + '/' + c.ref : '/board'
                    }
                    search={isPractice ? {} : target(byId.get(c.project_id)!.slug, c.ref)}
                  >
                    <div className="flex">
                      <ProjectGlyph
                        index={projects.data?.findIndex((p) => p.id === c.project_id) ?? 0}
                        small
                      />
                      <em>{c.ref}</em>
                    </div>
                    <h3 className="line-clamp-3 [overflow-wrap:anywhere]" title={c.title}>
                      {c.title}
                    </h3>
                    <WorkBadge card={c} />
                  </Link>
                ))}
                {name === 'open' && owner && !!projects.data?.length && (
                  <button className="btn add" onClick={() => setAdding(true)}>
                    <Glyph name="Plus" size={16} />
                    {t('task')}
                  </button>
                )}
              </section>
            );
          })}
        </div>
      )}
      {!isPractice && typeof ticket === 'string' && typeof slug === 'string' && (
        <Suspense fallback={null}>
          <TaskDrawer
            slug={slug}
            cardRef={ticket}
            order={lanes.flatMap(
              (name) => cards?.filter((c) => lane(c) === name).map((c) => c.ref) ?? [],
            )}
            onOpen={open}
            onClose={close}
          />
        </Suspense>
      )}
      {adding && projects.data && (
        <NewTask
          projects={projects.data}
          initial={byId.get(filter)?.slug}
          close={() => setAdding(false)}
        />
      )}
    </>
  );
}
export default defineRoute({
  path: '/board',
  component: Workspace,
  nav: { labelKey: 'workspace:board', order: 12 },
});
