/**
 * After a person changed what a link may write (direction, mapping, source settings): what differs stays listed at
 * the card as not yet reported until it really was sent, and changes the source refused before are offered again.
 */
import type { AppContext } from '../../context.ts';
import { GONE_MARK, unsentMark } from './leads.ts';
import { hashValue, localValue } from './mapping.ts';
import { changedTargets } from './push.ts';

export function markPending(ctx: AppContext, linkId: string, now: string): void {
  const { repos } = ctx;
  const link = repos.syncLinks.get(linkId);
  if (!link) return;
  const writes = link.direction === 'two_way';
  if (writes) {
    for (const row of repos.syncOutbox.listByLink(linkId)) {
      if (row.state === 'rejected' || row.state === 'dead')
        repos.syncOutbox.deleteByItem(row.item_id);
    }
  }
  for (const item of repos.syncItems.listByLink(linkId)) {
    const card = item.card_id ? repos.cards.get(item.card_id) : undefined;
    if (!card) continue;
    const hashes = { ...item.base_hashes };
    let changed = false;
    if (!writes) {
      // A link that only reads says so itself.
      for (const [key, mark] of Object.entries(hashes)) {
        if (!key.startsWith(unsentMark('')) || !mark.startsWith('pending:')) continue;
        delete hashes[key];
        changed = true;
      }
    } else if (!card.archived && hashes[GONE_MARK] !== '1') {
      for (const target of changedTargets(link.mapping, hashes, card)) {
        if (hashes[unsentMark(target)] !== undefined) continue;
        hashes[unsentMark(target)] = `pending:${hashValue(localValue(card, target))}`;
        changed = true;
      }
    }
    if (changed)
      repos.syncItems.upsert({
        link_id: linkId,
        external_id: item.external_id,
        base_hashes: hashes,
        now,
      });
  }
}

/** Cards of an import-only link whose values would be sent if it were turned to two-way. */
export function countUnreported(ctx: AppContext, linkId: string): number {
  const link = ctx.repos.syncLinks.get(linkId);
  if (!link) return 0;
  return ctx.repos.syncItems.listByLink(linkId).filter((item) => {
    const card = item.card_id ? ctx.repos.cards.get(item.card_id) : undefined;
    if (!card || card.archived || item.base_hashes[GONE_MARK] === '1') return false;
    return changedTargets(link.mapping, item.base_hashes, card).length > 0;
  }).length;
}
