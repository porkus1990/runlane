/**
 * Where a synchronised card comes from, independent of the source row: connector, repository (or system) and board.
 * Together with the external ID it recognises a card again after its source was removed and set up anew.
 */
import type { AppContext } from '../../context.ts';
import { hashValue } from './mapping.ts';

export function originKey(connector: string, config: unknown, externalBoardId: string): string {
  const values = (config ?? {}) as Record<string, unknown>;
  const where = values['repository'] ?? [values['provider'] ?? null, values['baseUrl'] ?? null];
  return hashValue(['origin', connector, where, externalBoardId]);
}

/** Cards from before the key existed get it from their source, as long as that still exists. */
export function backfillOrigins(ctx: AppContext): number {
  let done = 0;
  for (const card of ctx.repos.cards.listSyncRefsWithoutOrigin()) {
    const source = ctx.repos.syncSources.get(card.source_id);
    if (!source) continue;
    ctx.repos.cards.setSyncOrigin(
      card.id,
      originKey(source.connector, source.config, card.external_board_id),
    );
    done += 1;
  }
  return done;
}
