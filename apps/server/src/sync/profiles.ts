/**
 * Stored mapping profiles per connector (for example "personal-cockpit"). A profile is only a saved mapping; the
 * connectors that ship profiles register them (SY-6, SY-7, SY-8). Without a registration `registry.profile(...)`
 * answers `undefined` and the API reports an unknown profile.
 */
import { syncMappingSchema, type SyncMapping } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { deriveMapping } from './engine/mapping.ts';
import type { EngineDeps } from './engine/types.ts';
import { GIT_FILES_PROFILES } from './connectors/git-files/profiles.ts';

const profiles = new WeakMap<AppContext, Map<string, SyncMapping>>();

const keyOf = (connector: string, name: string) => `${connector}\u0000${name}`;

/** Profiles that ship with the built-in connectors (one line per connector). */
const builtin = new Map<string, SyncMapping>(
  Object.entries(GIT_FILES_PROFILES).map(([name, mapping]) => [
    keyOf('git-files', name),
    syncMappingSchema.parse(mapping),
  ]),
);

export function registerSyncProfile(
  ctx: AppContext,
  connector: string,
  name: string,
  mapping: unknown,
): void {
  let map = profiles.get(ctx);
  if (!map) profiles.set(ctx, (map = new Map()));
  map.set(keyOf(connector, name), syncMappingSchema.parse(mapping));
}

export const syncProfileOf = (
  ctx: AppContext,
  connector: string,
  name: string,
): SyncMapping | undefined =>
  profiles.get(ctx)?.get(keyOf(connector, name)) ?? builtin.get(keyOf(connector, name));

/** Names of the stored profiles of a connector (for the connector list of the API), sorted. */
export function syncProfileNames(ctx: AppContext, connector: string): string[] {
  const prefix = `${connector}\u0000`;
  return [...new Set([...(profiles.get(ctx)?.keys() ?? []), ...builtin.keys()])]
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length))
    .sort();
}

/**
 * Mapping of a board that is connected automatically (`auto_create`): the profile named by the source's `preset`
 * (for example "personal-cockpit"), otherwise the mapping derived from the board's columns.
 */
export const profileForSource =
  (ctx: AppContext): NonNullable<EngineDeps['profileFor']> =>
  (source, _board, columns) => {
    const preset = source.config['preset'];
    return (
      (typeof preset === 'string' ? syncProfileOf(ctx, source.connector, preset) : undefined) ??
      deriveMapping(columns)
    );
  };
