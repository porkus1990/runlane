/**
 * Version of the runner program. Server and runner are built from the same repository, so the
 * server can tell an outdated runner apart. Raise `version` in this package's package.json when
 * the runner changes (D-144).
 */
import manifest from '../package.json' with { type: 'json' };
export { RUNNER_PROTOCOL_VERSION } from '@werkbank/shared';

export const RUNNER_VERSION: string = manifest.version;

/** Compares `x.y.z`; anything unreadable counts as not older. */
export function isOlderVersion(version: string, than: string): boolean {
  const parse = (value: string) => /^(\d+)\.(\d+)\.(\d+)/.exec(value)?.slice(1).map(Number);
  const a = parse(version);
  const b = parse(than);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! < b[i]!;
  return false;
}
