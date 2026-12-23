/** A card on its own page. Sections and actions are those of the side panel (`TaskEditor`). */
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { useNavigate } from '@tanstack/react-router';
import { lazy, Suspense, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { boardQuery, cardQuery, projectsQuery } from '../board/api.ts';
import { attention, workspaceQuery } from '../board/workspace.ts';
import { CopyLink } from '../components/card/CopyLink.tsx';
import { ReviewPage } from '../components/card/ReviewPage.tsx';
import { Glyph, ProjectGlyph } from '../components/Glyph.tsx';
import { Badge, WorkBadge } from '../components/home/Overview.tsx';
import { Recovery } from '../components/Recovery.tsx';
import { StaleBanner } from '../components/StaleBanner.tsx';
import { resolvePermissions } from '../lib/permissions.ts';
import { useLiveRuns } from '../runs/api.ts';
import '../styles/task.css';
import '../styles/ticket.css';

const TaskEditor = lazy(async () => ({
  default: (await import('../components/card/TaskEditor.tsx')).TaskEditor,
}));

function Task() {
  const { slug, ref } = useParams({ strict: false }) as { slug: string; ref: string };
  const router = useRouter();
  const search = useSearch({ strict: false });
  const requestedReview = search['review'] === true;
  // `edit` is what old links carry: show the card, also while it waits for a review.
  const asCard = search['edit'] === true;
  const source = useLocation({ select: (location) => location.state.fromWorkspace });
  const navigate = useNavigate();
  const { t } = useTranslation('workspace');
  const board = useQuery(boardQuery(slug));
  const detail = useQuery(cardQuery(ref));
  const projects = useQuery(projectsQuery);
  const work = useQuery(workspaceQuery);
  useLiveRuns();
  const item = detail.data && work.data?.byId.get(detail.data.card.id);
  const [reviewDecision, setReviewDecision] = useState<'accept' | 'revise'>();
  const [keepReview, setKeepReview] = useState(false);
  const back = () => {
    if (source === '/projects/' + slug) void navigate({ to: source, replace: true });
    else if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: '/projects/' + slug });
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]'))
        return;
      // Escape in a field must not leave the page.
      if ((e.target as HTMLElement).closest('input, textarea, select')) return;
      back();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  const err = detail.error ?? board.error ?? work.error;
  if (!board.data || !detail.data || !work.data)
    return err ? <Recovery error={err} /> : <p role="status">{t('common:loading')}</p>;
  const { card } = detail.data;
  if (card.project_id !== board.data.project.id) return <p>{t('common:notFound.title')}</p>;
  const project = board.data.project;
  const review =
    !asCard &&
    item &&
    (attention(item) === 'review' || requestedReview || keepReview) &&
    card.pr?.state === 'open' &&
    /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/i.test(card.pr.url) &&
    resolvePermissions(board.data.permissions).review;
  const task = '/tasks/' + slug + '/' + ref;
  return (
    <>
      {err && (
        <StaleBanner
          error={err}
          readAgain={() => {
            void detail.refetch();
            void board.refetch();
            void work.refetch();
          }}
        />
      )}
      <button className="quiet back" onClick={back}>
        <Glyph name="ArrowLeft" size={16} />
        {t('back')}
      </button>
      <div className="taskmeta">
        <ProjectGlyph small index={projects.data?.findIndex((p) => p.id === project.id) ?? 0} />
        <Link to={'/projects/' + slug}>{project.name}</Link>
        <h1 className="task-reference">{ref}</h1>
        {!item ? (
          <Badge text={t('card:archived')} color="gray" />
        ) : reviewDecision === 'revise' ? (
          <Badge text={t('reworkRequested')} color="green" />
        ) : (
          <WorkBadge card={item} />
        )}
        <CopyLink />
        {review && (
          <Link
            className="btn task-mode"
            to={task}
            search={{ edit: true }}
            state={{ fromWorkspace: source }}
            replace
          >
            <Glyph name="FileText" size={15} />
            {t('openCard')}
          </Link>
        )}
      </div>
      {review ? (
        <>
          <h2 className="task-review-title">{card.title}</h2>
          <ReviewPage
            key={ref}
            card={card}
            onDecisionStart={() => setKeepReview(true)}
            onDecision={setReviewDecision}
          />
        </>
      ) : (
        <Suspense fallback={<p role="status">{t('common:loading')}</p>}>
          <TaskEditor
            key={detail.data.card.id}
            detail={detail.data}
            board={board.data}
            onOpen={(next) =>
              void navigate({
                to: '/tasks/' + slug + '/' + next,
                state: { fromWorkspace: source },
              })
            }
          />
        </Suspense>
      )}
    </>
  );
}
function TaskPage() {
  const { ref } = useParams({ strict: false });
  return <Task key={ref} />;
}

export default TaskPage;
