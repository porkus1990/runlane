/**
 * Where a synchronised card comes from: everything that tells one source system from another, plus the board.
 * Together with the external ID it recognises a card again after its source was removed and set up anew.
 * Connectors without such an identity are only themselves (the source ID), so nothing foreign is taken over.
 */
import type { SyncSourceRow } from '@runlane/db';
import type { AppContext } from '../../context.ts';
import { hashValue } from './mapping.ts';

type Source = Pick<SyncSourceRow, 'id' | 'connector' | 'config'>;

/** Connectors whose configuration names the source system; all others are known by the source row only. */
export const hasOwnIdentity = (connector: string): boolean =>
  connector === 'git-files' || connector === 'git-issues';

function identity(source: Source): unknown {
  const config = (source.config ?? {}) as Record<string, unknown>;
  if (source.connector === 'git-files') {
    const repository = (config['repository'] ?? {}) as Record<string, unknown>;
    return [
      repository['provider'] ?? null,
      repository['baseUrl'] ?? null,
      repository['owner'] ?? null,
      repository['name'] ?? null,
      config['branch'] ?? 'main',
    ];
  }
  // The repository is the board ID.
  if (source.connector === 'git-issues') {
    return [config['provider'] ?? 'github', config['base_url'] ?? null];
  }
  return source.id;
}

export function originKey(source: Source, externalBoardId: string): string {
  return hashValue(['origin', source.connector, identity(source), externalBoardId]);
}

/** Cards from before the key existed get it from their source, as long as that still exists. */
export function backfillOrigins(ctx: AppContext): number {
  let done = 0;
  for (const card of ctx.repos.cards.listSyncRefsWithoutOrigin()) {
    const source = ctx.repos.syncSources.get(card.source_id);
    if (!source) continue;
    ctx.repos.cards.setSyncOrigin(card.id, originKey(source, card.external_board_id));
    done += 1;
  }
  return done;
}
