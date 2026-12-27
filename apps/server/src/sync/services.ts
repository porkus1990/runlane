/** Adapter from the engine (SY-3) and the connector registry (SY-9) to the narrow ports of the API (SY-4). */
import type { AppContext } from '../context.ts';
import type { ConnectorInfo, SyncServices } from './api-ports.ts';
import type { SyncEngine } from './engine/index.ts';
import type { LiveSync } from './engine/live.ts';
import { markPending } from './engine/write-back.ts';
import { syncNow } from './clock.ts';
import { syncProfileOf } from './profiles.ts';
import type { RegisteredConnector, SyncRegistry } from './registry.ts';

const infoOf = (entry: RegisteredConnector): ConnectorInfo => ({
  name: entry.key,
  version: entry.version,
  title: entry.title,
  capabilities: [...entry.capabilities],
  configSchema: entry.configJsonSchema,
  validateConfig: (config) => entry.validateConfig(config),
});

export function buildSyncServices(
  ctx: AppContext,
  engine: SyncEngine,
  registry: () => SyncRegistry,
  live: Pick<LiveSync, 'linkChanged'>,
): SyncServices {
  return {
    engine: {
      runNow: (linkId) => engine.runNow(linkId),
      discover: (sourceId) => engine.discover(sourceId),
      linkChanged: (linkId) => {
        markPending(ctx, linkId, syncNow(ctx).toISOString());
        live.linkChanged(linkId);
      },
      previewLink: (linkId, options) => engine.previewLink(linkId, options),
      resolveConflict: (conflictId, choice, actor) =>
        engine.resolveConflict(conflictId, choice, actor),
      conflictValues: (conflictId) => engine.conflictValues(conflictId),
      cardHints: (projectId, cardId) => engine.cardHints(projectId, cardId),
      resolveHints: (projectId, cardId, hints, choice, actor) =>
        engine.resolveHints(projectId, cardId, hints, choice, actor),
    },
    registry: {
      list: () => registry().list().map(infoOf),
      get: (name) => {
        const entry = registry().get(name);
        return entry ? infoOf(entry) : undefined;
      },
      profile: (connector, name) => syncProfileOf(ctx, connector, name),
    },
  };
}
