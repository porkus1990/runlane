import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api.ts';
import { useServerEvent } from '../../lib/events.ts';

interface Runs {
  runs: { attempt: number; model: string | null }[];
}

/** Which model the latest run of the card got. */
export function LastRunModel({ cardId }: { cardId: string }) {
  const { t } = useTranslation('models');
  const client = useQueryClient();
  const queryKey = ['card-last-run', cardId];
  const { data } = useQuery({ queryKey, queryFn: () => api<Runs>(`/cards/${cardId}/runs`) });
  useServerEvent('run', () => void client.invalidateQueries({ queryKey }));
  const run = data?.runs.at(-1);
  if (!run) return null;
  return (
    <p className="text-sm text-muted">
      {t('lastRun', { attempt: run.attempt, model: run.model ?? t('executorDefault') })}
    </p>
  );
}
