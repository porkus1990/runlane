import { useEffect } from 'react';
import { useNavigate, useParams, useLocation } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import type { ApiCard } from '../../board/types.ts';
import { Button } from '../Button.tsx';
export interface Changes {
  sha: string;
  url: string;
  base: string;
  checks: 'success' | 'pending' | 'failure' | 'none';
  files: { filename: string; additions: number; deletions: number; patch?: string }[];
}

// Only restore focus on the same history entry, never on a new visit to this card.
let reviewOrigin: string | undefined;

/** The project editor and inbox open the same review, with the original route in history. */
export function Review({ card }: { card: ApiCard }) {
  const { t } = useTranslation('card');
  const { slug } = useParams({ strict: false });
  const navigate = useNavigate();
  const entry = useLocation({ select: (l) => l.state.__TSR_key });
  const restore = !!entry && entry === reviewOrigin;
  useEffect(() => {
    if (restore) reviewOrigin = undefined;
  }, [restore]);
  return (
    <Button
      variant="secondary"
      data-autofocus={restore || undefined}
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
