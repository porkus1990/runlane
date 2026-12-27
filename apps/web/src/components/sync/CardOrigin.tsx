import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { ApiCard } from '../../board/types.ts';
import { projectConflictsQuery, projectLinksQuery } from '../../sync/api.ts';
import { cardOrigin, conflictCardIds, usesHints } from '../../sync/view.ts';

/** Origin and open-conflict state of a card; both queries only run for cards the sync created. */
type SyncedCard = Pick<ApiCard, 'id' | 'project_id'> & { external_ref?: ApiCard['external_ref'] };

export function useCardSync(card: SyncedCard, canManage: boolean) {
  const synced = card.external_ref?.provider === 'sync';
  const links = useQuery({ ...projectLinksQuery(card.project_id), enabled: synced });
  // Conflicts are for leads and the owner only (fail closed: nothing is asked without the right).
  const conflicts = useQuery(projectConflictsQuery(card.project_id, synced && canManage));
  const open = synced && conflictCardIds(conflicts.data).has(card.id);
  const origin = synced ? cardOrigin(card.external_ref ?? null, links.data) : null;
  const hint = open && usesHints(links.data?.find((l) => l.id === origin?.linkId));
  return { origin, conflict: open && !hint, hint };
}

/** Calm for a hint (nothing is wrong), in the warning colour for a conflict of the older rules. */
function SyncBadge({ hint, conflict }: { hint: boolean; conflict: boolean }) {
  const { t } = useTranslation('sync');
  if (hint) {
    return (
      <span className="rounded-full border border-border px-2 text-xs text-muted">
        {t('card.hint')}
      </span>
    );
  }
  if (!conflict) return null;
  return (
    <span className="rounded-full border border-warning px-2 text-xs text-warning">
      {t('card.conflict')}
    </span>
  );
}

/** "from <source> · <board>" with a link to the original (http/https only) and the conflict badge. */
export function CardOriginNote({ card, canManage }: { card: ApiCard; canManage: boolean }) {
  const { t } = useTranslation('sync');
  const { origin, conflict, hint } = useCardSync(card, canManage);
  if (!origin) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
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
      <SyncBadge hint={hint} conflict={conflict} />
    </p>
  );
}

/** Compact variant for the board tile: source name and the conflict badge, no link (the tile is a button). */
export function CardOriginTile({ card, canManage }: { card: SyncedCard; canManage: boolean }) {
  const { t } = useTranslation('sync');
  const { origin, conflict, hint } = useCardSync(card, canManage);
  if (!origin) return null;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
      <span>{t('card.originShort', { source: origin.source })}</span>
      <SyncBadge hint={hint} conflict={conflict} />
    </span>
  );
}
