import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams, Navigate, useLocation } from '@tanstack/react-router';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { boardQuery } from '../board/api.ts';
import { NO_FILTERS } from '../board/filters.ts';
import { Board } from '../components/board/Board.tsx';
import { IssueSync } from '../components/issues/IssueSync.tsx';
import { ProjectSettings } from '../components/project/ProjectSettings.tsx';
import { Glyph } from '../components/Glyph.tsx';
import '../styles/project-board.css';
import { PluginSlot } from '../components/plugins/PluginSlot.tsx';
import { api, errorText } from '../lib/api.ts';
import { useAutomation, useLiveRuns } from '../runs/api.ts';

function ProjectBoard({ slug }: { slug: string }) {
  const { t } = useTranslation('board');
  const navigate = useNavigate();
  const board = useQuery(boardQuery(slug));
  const [filters, setFilters] = useState(NO_FILTERS);
  const needle = filters.q.trim();
  const search = useQuery({
    queryKey: ['board-search', slug, needle],
    enabled: !!needle,
    queryFn: async ({ signal }) => {
      const result = await api<{ ids: string[] } | { cards: { id: string }[] }>(
        '/projects/' + encodeURIComponent(slug) + '/cards?view=ids&q=' + encodeURIComponent(needle),
        { signal },
      );
      return new Set('ids' in result ? result.ids : result.cards.map((c) => c.id));
    },
  });
  const activeFilters = useMemo(
    () => ({ ...filters, matchedIds: search.data }),
    [filters, search.data],
  );
  useLiveRuns();
  const paused = useAutomation(!!board.data && !board.data.permissions).data?.paused;

  const open = useCallback(
    (ref: string) =>
      void navigate({
        to: `/tasks/${slug}/${ref}`,
        search: { edit: true },
        state: { fromWorkspace: '/projects/' + slug },
      }),
    [navigate, slug],
  );
  const labels = useMemo(
    () => [...new Set(board.data?.cards.flatMap((c) => c.labels))].sort(),
    [board.data],
  );

  if (board.error) {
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
      {search.error && <p role="alert">{errorText(t, search.error)}</p>}
      <Board
        slug={slug}
        board={board.data}
        filters={activeFilters}
        onOpen={open}
        labels={labels}
        onChange={setFilters}
        project={
          <>
            <Link
              to="/board"
              search={{ project: slug }}
              className="project-back"
              aria-label={t('workspace:toBoard')}
              title={t('workspace:toBoard')}
            >
              <Glyph name="ArrowLeft" size={17} />
            </Link>
            <h1
              className="min-w-0 truncate text-xl sm:text-2xl tracking-tight font-bold"
              title={board.data.project.name}
            >
              {board.data.project.name}
            </h1>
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
            {!board.data.permissions && (
              <>
                <IssueSync project={board.data.project} />
                <ProjectSettings project={board.data.project} repos={board.data.repos} />
              </>
            )}
          </>
        }
      >
        {/* Plugins of the project view; takes no room without any. */}
        <div className="flex max-h-[35dvh] shrink-0 flex-col gap-2 overflow-y-auto px-4 empty:hidden">
          {!board.data.permissions && (
            <PluginSlot slot="project-tab" context={{ project_id: board.data.project.id }} />
          )}
        </div>
      </Board>
    </div>
  );
}

export default function BoardPage() {
  const { slug, card } = useParams({ strict: false }) as { slug: string; card?: string };
  const from = useLocation({ select: (location) => location.state.fromWorkspace });
  if (card)
    return (
      <Navigate
        replace
        to={`/tasks/${slug}/${card}`}
        search={{ edit: true }}
        state={{ fromWorkspace: from ?? '/projects/' + slug }}
      />
    );
  return <ProjectBoard key={slug} slug={slug} />;
}
