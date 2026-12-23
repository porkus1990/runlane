import { DndContext, MouseSensor, TouchSensor, useSensor, useSensors } from '@dnd-kit/core';
import type { DragEndEvent } from '@dnd-kit/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch, useLocation, useRouter } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { lazy, Suspense, useState } from 'react';
import { useNotice } from '../app/notice.ts';
import { defineRoute } from '../app/route.ts';
import { boardQuery, projectsQuery } from '../board/api.ts';
import { LANE_ROLES, lanes, targetColumn, type Lane } from '../board/lanes.ts';
import { workspaceQuery, lane, type WorkCard } from '../board/workspace.ts';
import { OverviewLane, OverviewTicket } from '../components/board/OverviewLanes.tsx';
import { useConfirm } from '../components/Confirmation.tsx';
import { Glyph } from '../components/Glyph.tsx';
import { NewTask } from '../components/home/NewTask.tsx';
import { StaleBanner } from '../components/StaleBanner.tsx';
import { api, errorText } from '../lib/api.ts';
import { meQuery } from '../lib/auth.ts';
import { isPractice } from '../lib/practice.ts';
const TaskDrawer = lazy(() => import('../components/card/TaskDrawer.tsx'));

/** "All projects": every card by state, with filters and dragging within its project. */
function Workspace() {
  const { t } = useTranslation('workspace');
  const [adding, setAdding] = useState(false);
  const [needle, setNeedle] = useState('');
  const owner = useQuery(meQuery).data?.role === 'owner';
  const navigate = useNavigate();
  const search = useSearch({ strict: false });
  const project = typeof search['project'] === 'string' ? search['project'] : undefined;
  // The practice workspace has no project pages; there `project` stays a filter.
  const selection = isPractice ? project : search['only'];
  const ticket = typeof search['ticket'] === 'string' ? search['ticket'] : undefined;
  const slug = typeof search['ticketProject'] === 'string' ? search['ticketProject'] : undefined;
  const router = useRouter();
  const stacked = useLocation({ select: (l) => l.state.boardOverlay });
  const projects = useQuery(projectsQuery);
  const items = useQuery(workspaceQuery);
  const failure = projects.error ?? items.error;
  const byId = new Map(projects.data?.map((p) => [p.id, p]));
  const filtered = projects.data?.find((p) => p.slug === selection);
  const q = needle.trim().toLowerCase();
  const cards = items.data?.cards.filter(
    (c) =>
      byId.has(c.project_id) &&
      (!filtered || c.project_id === filtered.id) &&
      (!q || (c.ref + ' ' + c.title).toLowerCase().includes(q)),
  );
  const editable = owner
    ? (projects.data ?? [])
    : (projects.data ?? []).filter((p) => p.permissions?.edit === true);
  const params = (next: { ticketProject?: string; ticket?: string; only?: string }) => ({
    ...(filtered && !isPractice && { only: filtered.slug }),
    ...next,
  });
  const open = (ref: string) => {
    const row = cards?.find((c) => c.ref === ref);
    const to = row ? byId.get(row.project_id)?.slug : slug;
    if (to)
      void navigate({
        to: '/board',
        search: params({ ticketProject: to, ticket: ref }),
        resetScroll: false,
        replace: true,
        state: { boardOverlay: stacked },
      });
  };
  const close = () => {
    if (stacked && router.history.canGoBack()) router.history.back();
    else void navigate({ to: '/board', search: params({}), replace: true, resetScroll: false });
  };

  const client = useQueryClient();
  const notify = useNotice();
  const ask = useConfirm();
  const move = useMutation({
    mutationFn: async ({ card, to }: { card: WorkCard; to: Lane }) => {
      const owning = byId.get(card.project_id)!;
      const board = await client.fetchQuery({ ...boardQuery(owning.slug), staleTime: 0 });
      if (board.permissions?.edit !== true) return notify(t('boardMove.forbidden'));
      const column = targetColumn(board.columns, to);
      if (!column) return notify(t('boardMove.noColumn', { project: owning.name }));
      if (board.cards.find((c) => c.id === card.id)?.column_id === column.id)
        return notify(t('boardMove.stays', { column: column.name }));
      if (column.trigger?.on_enter === 'start_run' && !(await ask(t('card:quick.trigger')))) return;
      await api(`/cards/${card.ref}/move`, {
        method: 'POST',
        body: { column_id: column.id, after_id: null, before_id: null },
      });
      notify(t('boardMove.done', { ref: card.ref, column: column.name }));
    },
    onSettled: () =>
      Promise.all(
        [['board'], ['card'], ['projects']].map((queryKey) =>
          client.invalidateQueries({ queryKey }),
        ),
      ),
  });
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // A short press first, so that swiping still scrolls.
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  );
  const drop = ({ active, over }: DragEndEvent) => {
    const card = cards?.find((c) => c.id === active.id);
    const to = over?.id as Lane | undefined;
    if (card && to && LANE_ROLES[to] && lane(card) !== to) move.mutate({ card, to });
  };

  return (
    <>
      <div className="between pagetitle">
        <h1>{t('allProjects')}</h1>
      </div>
      <div className="overview-filters" role="search">
        <input
          type="search"
          aria-label={t('boardFilter.text')}
          placeholder={t('boardFilter.text')}
          value={needle}
          onChange={(e) => setNeedle(e.target.value)}
        />
        <select
          aria-label={t('home:desk.project')}
          value={filtered?.id ?? ''}
          onChange={(e) => {
            const next = byId.get(e.target.value)?.slug;
            void navigate({
              to: '/board',
              replace: true,
              search: next ? (isPractice ? { project: next } : { only: next }) : {},
            });
          }}
        >
          <option value="">{t('allProjects')}</option>
          {projects.data?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        {filtered && !isPractice && (
          <a className="btn" href={'/projects/' + filtered.slug}>
            <Glyph name="Columns3" size={16} />
            {t('toBoard')}
          </a>
        )}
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
      {move.error && <p role="alert">{errorText(t, move.error)}</p>}
      {!cards || projects.isPending ? (
        failure ? (
          <p role="alert">{errorText(t, failure)}</p>
        ) : (
          <p>{t('common:loading')}</p>
        )
      ) : (
        <DndContext sensors={sensors} onDragEnd={drop}>
          <div className="lanes">
            {lanes.map((name) => {
              const matches = cards.filter((c) => lane(c) === name);
              return (
                <OverviewLane key={name} name={name} count={matches.length}>
                  {matches.map((card) => (
                    <OverviewTicket
                      key={card.id}
                      card={card}
                      project={byId.get(card.project_id)!}
                      index={projects.data?.findIndex((p) => p.id === card.project_id) ?? 0}
                      selected={ticket === card.ref}
                      search={params({
                        ticketProject: byId.get(card.project_id)!.slug,
                        ticket: card.ref,
                      })}
                      onOpen={open}
                    />
                  ))}
                  {name === 'open' && editable.length > 0 && (
                    <button className="btn add" onClick={() => setAdding(true)}>
                      <Glyph name="Plus" size={16} />
                      {t('task')}
                    </button>
                  )}
                </OverviewLane>
              );
            })}
          </div>
        </DndContext>
      )}
      {!isPractice && ticket && slug && (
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
      {adding && (
        <NewTask projects={editable} initial={filtered?.slug} close={() => setAdding(false)} />
      )}
    </>
  );
}
export default defineRoute({
  path: '/board',
  component: Workspace,
  nav: { labelKey: 'workspace:board', order: 12 },
});
