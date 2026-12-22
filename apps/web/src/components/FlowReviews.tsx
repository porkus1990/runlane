import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../lib/api.ts';
import { Button } from './Button.tsx';

export type Draft = {
  ref: string;
  operation: string;
  target: string;
  text: string;
  hash: string;
  project: string;
  state: string;
  review: boolean;
};
export function MessagePreview({ draft }: { draft: Draft }) {
  return (
    <div className="space-y-2 break-words rounded-control bg-surface-2 p-3 text-sm">
      <strong>{draft.target}</strong>
      <p className="whitespace-pre-wrap">{draft.text}</p>
    </div>
  );
}
type Review = Draft & { id: string };
export function FlowReviews() {
  const { t } = useTranslation('flows');
  const items = useQuery({
    queryKey: ['flow-reviews'],
    queryFn: () => api<Review[]>('/flows/reviews'),
    refetchInterval: 30000,
  });
  const decide = useMutation({
    mutationFn: ({ review, approve }: { review: Review; approve: boolean }) =>
      api<{ state: string }>('/projects/' + review.project + '/flow-review', {
        method: 'POST',
        body: { id: review.id, hash: review.hash, approve },
      }),
    onSettled: () => items.refetch(),
  });
  if (!items.data?.length && !decide.error && !decide.data && !items.error) return null;
  return (
    <section className="grid gap-3">
      <h3 className="font-medium">{t('reviews')}</h3>
      {items.data?.map((review) => (
        <div key={review.id} className="grid gap-2">
          <MessagePreview draft={review} />
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={decide.isPending}
              onClick={() => decide.mutate({ review, approve: true })}
            >
              {t('approve')}
            </Button>
            <Button
              variant="secondary"
              disabled={decide.isPending}
              onClick={() => decide.mutate({ review, approve: false })}
            >
              {t('decline')}
            </Button>
          </div>
        </div>
      ))}
      {!!(items.error || decide.error) && (
        <p role="alert">{errorText(t, items.error ?? decide.error)}</p>
      )}
      {decide.data && <p role="status">{t(decide.data.state)}</p>}
    </section>
  );
}
