/** One way to the provider of a hosted repository, whatever the host. */
import type { HostedProviderId } from './base-url.ts';
import { createGiteaProvider } from './gitea.ts';
import { createGithubProvider } from './github.ts';
import { createGitlabProvider } from './gitlab.ts';
import { ProviderError, type GitProvider } from './types.ts';

export interface HostedProviderOptions {
  token: string;
  /** Needed for Gitea and GitLab; GitHub's address is fixed (D-53). */
  baseUrl?: string | undefined;
  webhookSecret?: string | undefined;
  fetcher?: typeof fetch | undefined;
}

export function createHostedProvider(
  provider: HostedProviderId,
  { token, baseUrl, webhookSecret, fetcher }: HostedProviderOptions,
): GitProvider {
  const common = {
    token,
    ...(webhookSecret === undefined ? {} : { webhookSecret }),
    ...(fetcher ? { fetcher } : {}),
  };
  if (provider === 'github') return createGithubProvider(common);
  if (!baseUrl) throw new ProviderError('rejected', 'Die Server-Adresse der Verbindung fehlt.');
  const create = provider === 'gitea' ? createGiteaProvider : createGitlabProvider;
  return create({ ...common, baseUrl });
}
