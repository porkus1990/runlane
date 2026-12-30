import { useEffect } from 'react';
import { useNavigate, useLocation } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import type { ApiCard } from '../../board/types.ts';
import { Button } from '../Button.tsx';
export interface Changes {
  sha: string;
  url: string;
  base: string;
  checks: 'success' | 'pending' | 'failure' | 'none' | 'not_run';
  files: { filename: string; additions: number; deletions: number; patch?: string }[];
}

// Only restore focus on the same history entry, never on a new visit to this card.
let reviewOrigin: string | undefined;

/** The project editor and inbox open the same review, with the original route in history. */
export function useReviewReturn() {
  const entry = useLocation({ select: (l) => l.state.__TSR_key });
  return !!entry && entry === reviewOrigin;
}

/** Whether Runlane can show the pull request itself (only GitHub has the API for it). */
export const canReview = (card: Pick<ApiCard, 'pr'> & { archived?: boolean }) =>
  !card.archived &&
  card.pr?.state === 'open' &&
  /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/i.test(card.pr.url);

export function Review({
  card,
  slug,
  primary = false,
}: {
  card: ApiCard;
  slug: string;
  primary?: boolean;
}) {
  const { t } = useTranslation('card');
  const navigate = useNavigate();
  const entry = useLocation({ select: (l) => l.state.__TSR_key });
  const restore = useReviewReturn();

  useEffect(() => {
    if (restore) {
      reviewOrigin = undefined;
      document.getElementById('task-review')?.focus();
    }
  }, [restore]);
  return (
    <Button
      variant={primary ? 'primary' : 'secondary'}
      className={primary ? 'brand' : ''}
      id="task-review"
      onClick={() => {
        reviewOrigin = entry;
        void navigate({
          to: '/tasks/' + slug + '/' + card.ref,
          search: { review: true },
          state: { fromWorkspace: '/board' },
        });
      }}
    >
      {t('review.title')}
    </Button>
  );
}
