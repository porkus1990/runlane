import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { CardUpdate } from '@runlane/shared';
import { useNotice } from '../../app/notice.ts';
import type { ApiCard } from '../../board/types.ts';
import { api, errorText } from '../../lib/api.ts';

/**
 * Archives or restores the open card. After archiving, the notice offers to undo it; the notice
 * outlives the editor, so the undo talks to the server on its own.
 */
export function useArchive(
  card: ApiCard,
  save: (patch: CardUpdate) => Promise<unknown>,
  onArchived?: () => void,
): () => void {
  const { t } = useTranslation('card');
  const notify = useNotice();
  const client = useQueryClient();
  const undo = () =>
    void api(`/cards/${card.ref}`, { method: 'PATCH', body: { archived: false } })
      .then(() => notify(t('restoredNotice')))
      .catch((error: unknown) => notify(errorText(t, error)))
      .finally(() =>
        Promise.all(
          [['board'], ['card'], ['projects']].map((queryKey) =>
            client.invalidateQueries({ queryKey }),
          ),
        ),
      );
  return () => {
    const archived = !card.archived;
    void save({ archived })
      .then(() => {
        if (!archived) return;
        notify(t('archivedNotice'), { label: t('undo'), run: undo });
        onArchived?.();
      })
      .catch(() => undefined);
  };
}
