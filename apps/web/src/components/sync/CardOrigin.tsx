import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { ApiCard } from '../../board/types.ts';
import { hintOverviewQuery, projectConflictsQuery, projectLinksQuery } from '../../sync/api.ts';
import { cardOrigin, conflictCardIds, usesHints } from '../../sync/view.ts';

/** Origin and open-conflict state of a card; both queries only run for cards the sync created. */
type SyncedCard = Pick<ApiCard, 'id' | 'project_id'> & { external_ref?: ApiCard['external_ref'] };

export function useCardSync(card: SyncedCard, canManage: boolean) {
  const synced = card.external_ref?.provider === 'sync';
  const links = useQuery({ ...projectLinksQuery(card.project_id), enabled: synced });
  const origin = synced ? cardOrigin(card.external_ref ?? null, links.data) : null;
  const leading = usesHints(links.data?.find((l) => l.id === origin?.linkId));
  // Both are for leads and the owner only (fail closed: nothing is asked without the right).
  const overview = useQuery({
    ...hintOverviewQuery(card.project_id),
    enabled: synced && canManage,
  });
  const conflicts = useQuery(
    projectConflictsQuery(card.project_id, synced && canManage && !!links.data && !leading),
  );
  const entry = overview.data?.cards.find((c) => c.card_id === card.id);
  return {
    origin,
    conflict: !leading && conflictCardIds(conflicts.data).has(card.id),
    hint: leading && !!entry?.hints,
    unsent: !!entry?.unsent,
  };
}

/** Calm for a hint or an unsent change, in the warning colour for a conflict of the older rules. */
function SyncBadge({
  hint,
  conflict,
  unsent,
}: {
  hint: boolean;
  conflict: boolean;
  unsent: boolean;
}) {
  const { t } = useTranslation('sync');
  const calm = 'rounded-full border border-border px-2 text-xs text-muted';
  return (
    <>
      {hint && <span className={calm}>{t('card.hint')}</span>}
      {unsent && <span className={calm}>{t('card.unsent')}</span>}
      {conflict && (
        <span className="rounded-full border border-warning px-2 text-xs text-warning">
          {t('card.conflict')}
        </span>
      )}
    </>
  );
}

/** "from <source> · <board>" with a link to the original (http/https only) and the conflict badge. */
export function CardOriginNote({ card, canManage }: { card: ApiCard; canManage: boolean }) {
  const { t } = useTranslation('sync');
  const { origin, ...badges } = useCardSync(card, canManage);
  if (!origin) return null;
  return (
    <p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
      <span>
        {origin.board
          ? t('card.origin', { source: origin.source, board: origin.board })
          : t('card.originSource', { source: origin.source })}
      </span>
      {origin.url && (
        <a
          href={origin.url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent underline"
        >
          {t('card.openOriginal')}
          <span className="sr-only"> {t('card.newTab')}</span>
        </a>
      )}
      <SyncBadge {...badges} />
    </p>
  );
}

/** Compact variant for the board tile: source name and the conflict badge, no link (the tile is a button). */
export function CardOriginTile({ card, canManage }: { card: SyncedCard; canManage: boolean }) {
  const { t } = useTranslation('sync');
  const { origin, ...badges } = useCardSync(card, canManage);
  if (!origin) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
      <span>{t('card.originShort', { source: origin.source })}</span>
      <SyncBadge {...badges} />
    </span>
  );
}
