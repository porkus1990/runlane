import { useQuery } from '@tanstack/react-query';
import {
  Link,
  useNavigate,
  useParams,
  useRouter,
  useLocation,
  useSearch,
} from '@tanstack/react-router';
import { useCallback, useMemo, useState, lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { boardQuery } from '../board/api.ts';
import { useToday } from '../board/today.ts';
import { filtersFromSearch, filtersToSearch, matches, type Filters } from '../board/filters.ts';
import { Board } from '../components/board/Board.tsx';
import { IssueSync } from '../components/issues/IssueSync.tsx';
import { ProjectSettings } from '../components/project/ProjectSettings.tsx';
import { Glyph } from '../components/Glyph.tsx';
import { StaleBanner } from '../components/StaleBanner.tsx';
import '../styles/project-board.css';
import { PluginSlot } from '../components/plugins/PluginSlot.tsx';
import { api, ApiRequestError, errorText } from '../lib/api.ts';
import { resolvePermissions } from '../lib/permissions.ts';
import { LimitsButton } from '../components/project/ProjectLimits.tsx';
import { ProjectSync, SyncCount } from '../components/sync/ProjectSync.tsx';
import { useAutomation, useLiveRuns } from '../runs/api.ts';
import { meQuery } from '../lib/auth.ts';

const TaskDrawer = lazy(() => import('../components/card/TaskDrawer.tsx'));

function ProjectBoard({ slug, card }: { slug: string; card?: string }) {
  const router = useRouter();
  const stacked = useLocation({ select: (l) => l.state.boardOverlay });
  const { t } = useTranslation('board');
  const navigate = useNavigate();
  const board = useQuery(boardQuery(slug));
  // The filters live in the address, so that they survive a reload and can be shared. The state is
  // what the inputs show; the address follows it without new history entries.
  const address = useSearch({ strict: false }) as Record<string, unknown>;
  const [filters, setState] = useState(() => filtersFromSearch(address));
  const written = JSON.stringify(filtersToSearch(filters));
  const current = JSON.stringify(filtersToSearch(filtersFromSearch(address)));
  const [seen, setSeen] = useState(current);
  if (seen !== current) {
    // The address changed from outside, e.g. a link or "back".
    setSeen(current);
    if (current !== written) setState(filtersFromSearch(address));
  }
  const setFilters = (next: Filters) => {
    setState(next);
    void navigate({
      to: '.',
      search: filtersToSearch(next),
      replace: true,
      resetScroll: false,
      state: (previous) => previous,
    });
  };
  const needle = filters.q.trim();
  const search = useQuery({
    queryKey: ['board-search', slug, needle],
    // The archive searches on its own.
    enabled: !!needle && !filters.archived,
    queryFn: async ({ signal }) => {
      const result = await api<{ ids: string[] } | { cards: { id: string }[] }>(
        '/projects/' + encodeURIComponent(slug) + '/cards?view=ids&q=' + encodeURIComponent(needle),
        { signal },
      );
      return new Set('ids' in result ? result.ids : result.cards.map((c) => c.id));
    },
  });
  const today = useToday();
  const userId = useQuery(meQuery).data?.id;
  const columns = board.data?.columns;
  const activeFilters = useMemo(
    () => ({
      ...filters,
      matchedIds: search.data,
      today,
      userId,
      doneColumns: new Set(columns?.filter((c) => c.role === 'done').map((c) => c.id)),
    }),
    [filters, search.data, today, userId, columns],
  );
  useLiveRuns();
  const rights = resolvePermissions(board.data?.permissions);
  const paused = useAutomation(rights.admin).data?.paused;

  const open = useCallback(
    (ref: string) =>
      void navigate({
        to: '/projects/' + slug + '/' + ref,
        search: (previous: Record<string, unknown>) => previous,
        replace: !!card,
        resetScroll: false,
        state: { boardOverlay: card ? stacked : true },
      }),
    [navigate, slug, card, stacked],
  );
  const close = () => {
    if (stacked && router.history.canGoBack()) router.history.back();
    else
      void navigate({
        to: '/projects/' + slug,
        search: (previous: Record<string, unknown>) => previous,
        replace: true,
        resetScroll: false,
      });
  };
  const order = useMemo(() => {
    if (!card || !board.data) return [];
    const lists = new Map(
      board.data.columns
        .filter((c) => !c.collapsed && (!activeFilters.role || c.role === activeFilters.role))
        .map((c) => [c.id, [] as string[]]),
    );
    for (const row of board.data.cards)
      if (matches(row, activeFilters)) lists.get(row.column_id)?.push(row.ref);
    return Array.from(lists.values()).flat();
  }, [board.data, activeFilters, !!card]);
  const labels = useMemo(
    () => [...new Set(board.data?.cards.flatMap((c) => c.labels))].sort(),
    [board.data],
  );

  // Data that is already shown stays; a failed refresh only adds a banner.
  if (board.error && !board.data) {
    if (board.error instanceof ApiRequestError && board.error.status === 403)
      return (
        <div role="alert" className="flex flex-col items-start gap-2 p-4">
          <h1 className="text-xl font-bold">{t('noAccess.title')}</h1>
          <p className="text-muted">{t('noAccess.hint')}</p>
          <Link to="/" className="text-accent underline">
            {t('common:notFound.back')}
          </Link>
        </div>
      );
    return (
      <p role="alert" className="p-4 text-danger">
        {errorText(t, board.error)}
      </p>
    );
  }
  if (!board.data) return <p className="p-4 text-muted">{t('common:loading')}</p>;

  return (
    <div className="project-board flex min-h-0 flex-1 flex-col gap-3 pt-3">
      {paused && (
        <Link to="/settings" className="ml-auto shrink-0 text-sm text-warning underline">
          {t('paused')}
        </Link>
      )}
      {board.error && <StaleBanner error={board.error} readAgain={() => void board.refetch()} />}
      {search.error && <p role="alert">{errorText(t, search.error)}</p>}
      <Board
        slug={slug}
        board={board.data}
        filters={activeFilters}
        onOpen={open}
        labels={labels}
        onChange={setFilters}
        searching={search.isFetching}
        project={
          <>
            <Link
              to="/board"
              className="project-back"
              aria-label={t('workspace:allProjects')}
              title={t('workspace:allProjects')}
            >
              <Glyph name="ArrowLeft" size={17} />
            </Link>
            <h1
              className="min-w-0 truncate text-xl sm:text-2xl tracking-tight font-bold"
              title={board.data.project.name}
            >
              {board.data.project.name}
            </h1>
            <SyncCount project={board.data.project} />
            {rights.admin && (
              <ProjectSettings
                key={slug}
                project={board.data.project}
                repos={board.data.repos}
                automationOnly
              />
            )}
          </>
        }
        options={
          <>
            <Link to={'/projects/' + slug + '/planning'} className="tool">
              <Glyph name="ListChecks" size={16} />
              {t('planning:planTitle')}
            </Link>
            <Link to={'/projects/' + slug + '/knowledge'} className="tool">
              <Glyph name="BookOpen" size={16} />
              {t('planning:knowledgeTitle')}
            </Link>
            {rights.admin ? (
              <>
                <IssueSync project={board.data.project} />
                <ProjectSync project={board.data.project} />
                <ProjectSettings project={board.data.project} repos={board.data.repos} />
              </>
            ) : (
              <>
                {rights.manage && <LimitsButton project={board.data.project} />}
                <ProjectSync project={board.data.project} />
              </>
            )}
          </>
        }
      >
        {/* Plugins of the project view; takes no room without any. */}
        <div className="flex max-h-[35dvh] shrink-0 flex-col gap-2 overflow-y-auto px-4 empty:hidden">
          {rights.admin && (
            <PluginSlot slot="project-tab" context={{ project_id: board.data.project.id }} />
          )}
        </div>
      </Board>
      {card && (
        <Suspense fallback={null}>
          <TaskDrawer slug={slug} cardRef={card} order={order} onOpen={open} onClose={close} />
        </Suspense>
      )}
    </div>
  );
}

export default function BoardPage() {
  const { slug, card } = useParams({ strict: false }) as { slug: string; card?: string };
  return <ProjectBoard key={slug} slug={slug} card={card} />;
}
