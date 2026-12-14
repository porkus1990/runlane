/**
 * Address of a self-hosted Gitea, Forgejo or GitLab. A token is only ever sent below this address
 * (DECISIONS.md D-200), so it is checked strictly: https (http only for this machine), no user
 * information, query or fragment.
 */
import { ProviderError, type RepoRef } from './types.ts';

export type HostedProviderId = 'github' | 'gitea' | 'gitlab';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

const invalid = () =>
  new ProviderError(
    'rejected',
    'Die Server-Adresse muss mit https:// beginnen (http:// nur für localhost) und darf weder Zugangsdaten noch „?“ oder „#“ enthalten.',
  );

/** Returns the normalised address without trailing slash; throws if it is not acceptable. */
export function parseBaseUrl(input: unknown): string {
  if (typeof input !== 'string' || /[\s\\?#@]/.test(input.trim())) throw invalid();
  const text = input.trim();
  if (!/^https?:\/\/[^/]/i.test(text) || !URL.canParse(text)) throw invalid();
  const url = new URL(text);
  if (url.protocol === 'http:' && !LOOPBACK.has(url.hostname)) throw invalid();
  if (url.username || url.password) throw invalid();
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

/** Whether `url` lies below `base`: same scheme, host, port and path prefix. */
export function isBelow(base: string, url: string): boolean {
  if (!URL.canParse(url)) return false;
  const root = new URL(`${parseBaseUrl(base)}/`);
  const target = new URL(url);
  return target.origin === root.origin && target.pathname.startsWith(root.pathname);
}

/** Web address of a pull request (GitLab: merge request). Built from the configured address. */
export function pullRequestUrl(
  provider: HostedProviderId,
  base: string,
  repo: RepoRef,
  number: number,
): string {
  const segment =
    provider === 'github' ? 'pull' : provider === 'gitea' ? 'pulls' : '-/merge_requests';
  return `${base}/${repo.owner}/${repo.name}/${segment}/${number}`;
}
