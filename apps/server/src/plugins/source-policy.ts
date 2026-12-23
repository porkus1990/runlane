/**
 * Which plugin sources the owner allows (DECISIONS E-06). Without a stored policy every source
 * works, as before; the diagnostics point that out. With one, everything it does not name is
 * refused. Built-in plugins ship with the server and are always allowed.
 */
import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { AppError } from '../errors.ts';
import type { PluginSource } from './sources.ts';

export const SOURCE_POLICY_KEY = 'plugin_sources';

const host = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(\*\.)?[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/, 'invalid host')
  .max(253);
const npmPattern = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(\*|(@[a-z0-9~-][a-z0-9._~-]*\/(\*|[a-z0-9~-][a-z0-9._~-]*))|[a-z0-9~-][a-z0-9._~-]*)$/)
  .max(214);

export const sourcePolicySchema = z.strictObject({
  /** Package names (`name`), scopes (`@scope/*`) or `*`. */
  npm: z.array(npmPattern).max(100),
  /** Host names (`github.com`) or `*.example.org`. */
  git_hosts: z.array(host).max(100),
  /** Whether plugins may come from a folder on this machine. */
  local_path: z.boolean(),
});
export type SourcePolicy = z.infer<typeof sourcePolicySchema>;

export function readSourcePolicy(ctx: AppContext): SourcePolicy | null {
  const stored = ctx.repos.settings.findByKey(SOURCE_POLICY_KEY)?.value;
  const parsed = sourcePolicySchema.safeParse(stored);
  return parsed.success ? parsed.data : null;
}

export function writeSourcePolicy(ctx: AppContext, policy: SourcePolicy | null): void {
  if (policy) {
    ctx.repos.settings.setValue(SOURCE_POLICY_KEY, policy);
    return;
  }
  const row = ctx.repos.settings.findByKey(SOURCE_POLICY_KEY);
  if (row) ctx.repos.settings.delete(row.id);
}

const NPM_NAME = /^((?:@[^/]+\/)?[^@/]+)@/;

function npmAllowed(patterns: string[], location: string): boolean {
  const name = NPM_NAME.exec(location)?.[1]?.toLowerCase();
  if (!name) return false;
  const scope = name.startsWith('@') ? name.slice(0, name.indexOf('/')) : null;
  return patterns.some((p) => p === '*' || p === name || (scope && p === `${scope}/*`));
}

function gitHost(location: string): string | null {
  try {
    const url = new URL(location.split('#')[0]!);
    return url.protocol === 'file:' ? null : url.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function hostAllowed(patterns: string[], hostname: string): boolean {
  return patterns.some((p) =>
    p.startsWith('*.')
      ? hostname.endsWith(p.slice(1)) && hostname.length > p.length - 1
      : p === hostname,
  );
}

/** Whether `policy` lets this source through; `null` is the unrestricted default. */
export function sourceAllowed(
  policy: SourcePolicy | null,
  source: PluginSource,
  location: string,
): boolean {
  if (!policy || source === 'builtin') return true;
  if (source === 'local-path') return policy.local_path;
  if (source === 'npm') return npmAllowed(policy.npm, location);
  // A file:// repository is a folder on this machine.
  const hostname = gitHost(location);
  return hostname === null ? policy.local_path : hostAllowed(policy.git_hosts, hostname);
}

export function assertSourceAllowed(ctx: AppContext, source: PluginSource, location: string): void {
  if (!sourceAllowed(readSourcePolicy(ctx), source, location)) {
    throw new AppError(
      400,
      'plugins.source_not_allowed',
      'Diese Quelle ist in den erlaubten Plugin-Quellen nicht freigegeben.',
    );
  }
}
