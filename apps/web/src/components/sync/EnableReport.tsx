import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../../lib/api.ts';
import { connectorsQuery, linkPath, type ProjectLink } from '../../sync/api.ts';
import { canEnableReport } from '../../sync/view.ts';
import { Button } from '../Button.tsx';

/** For a link that only brings in although its source could be written to: say so and offer the way back. */
export function EnableReport({
  project,
  link,
  onEnabled,
}: {
  project: string;
  link: ProjectLink;
  onEnabled: () => void;
}) {
  const { t } = useTranslation('sync');
  const client = useQueryClient();
  const connectors = useQuery(connectorsQuery);
  const enable = useMutation({
    mutationFn: () =>
      api(linkPath(project, link.id), { method: 'PATCH', body: { direction: 'two_way' } }),
    onSuccess: async () => {
      onEnabled();
      await client.invalidateQueries({ queryKey: ['sync'] });
    },
  });
  const connector = connectors.data?.find((c) => c.name === link.source.connector);
  if (!canEnableReport(link, connector?.capabilities)) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <p className="text-muted">{t('project.importOnly')}</p>
      <p className="text-muted">
        {link.unreported_cards
          ? t('project.sendsCards', { count: link.unreported_cards })
          : t('project.sendsAll')}
      </p>
      <Button
        variant="secondary"
        aria-label={`${t('project.enableReport')}: ${link.board.name}`}
        disabled={enable.isPending}
        onClick={() => enable.mutate()}
      >
        {t('project.enableReport')}
      </Button>
      {enable.error && (
        <p role="alert" className="text-danger">
          {errorText(t, enable.error)}
        </p>
      )}
    </div>
  );
}
