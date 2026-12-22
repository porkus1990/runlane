import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useRouter, useLocation } from '@tanstack/react-router';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { boardQuery } from '../board/api.ts';
import { NO_FILTERS } from '../board/filters.ts';
import { Board } from '../components/board/Board.tsx';
import { IssueSync } from '../components/issues/IssueSync.tsx';
import { ProjectSettings } from '../components/project/ProjectSettings.tsx';
import { CardPanel } from '../components/card/CardPanel.tsx';
import { PluginSlot } from '../components/plugins/PluginSlot.tsx';
import { api, errorText } from '../lib/api.ts';
import { useAutomation, useLiveRuns } from '../runs/api.ts';

/** Board of a project; with a card reference in the URL the card panel lies on top of it. */
function ProjectBoard({ slug, cardRef }: { slug: string; cardRef: string | undefined }) {
  const { t } = useTranslation('board');
  const navigate = useNavigate();
  const router = useRouter();
  const fromWorkspace = useLocation({ select: (l) => l.state.fromWorkspace });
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
    (ref: string) => void navigate({ to: `/projects/${slug}/${ref}` }),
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
    <div className="flex min-h-0 flex-1 flex-col gap-3 pt-3">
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
            <Link to="/" className="hidden lg:block text-muted hover:underline">
              {t('back')}
            </Link>
            <span aria-hidden className="hidden lg:block text-muted">
              /
            </span>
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
            <Link to={'/projects/' + slug + '/planning'} className="btn">
              {t('planning:planTitle')}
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
      {cardRef && (
        <CardPanel
          key={cardRef}
          cardRef={cardRef}
          board={board.data}
          onOpen={open}
          onClose={() => {
            if (fromWorkspace && router.history.canGoBack()) router.history.back();
            else void navigate({ to: `/projects/${slug}` });
          }}
        />
      )}
    </div>
  );
}

export default function BoardPage() {
  const { slug, card } = useParams({ strict: false }) as { slug: string; card?: string };
  return <ProjectBoard key={slug} slug={slug} cardRef={card} />;
}
