/**
 * `provider=local` (PLAN 8.1): a repository without a host. There are only branches; the result of
 * a run is a branch and its diff, which the runner reads with git. Everything that needs a host is
 * refused.
 */
import { ProviderError, type GitProvider } from './types.ts';

const unsupported = () =>
  Promise.reject(
    new ProviderError('unsupported', 'Lokale Repositories haben keinen Anbieter, nur Branches.'),
  );

export function createLocalProvider(): GitProvider {
  return {
    id: 'local',
    listRepos: async () => [],
    getRepo: unsupported,
    createRepo: unsupported,
    listIssues: async () => [],
    getReadme: unsupported,
    getFile: unsupported,
    openPullRequest: unsupported,
    findPullRequest: async () => null,
    updatePullRequest: unsupported,
    getPullRequest: unsupported,
    listChecks: async () => [],
    createIssue: unsupported,
    updateIssue: unsupported,
    commentIssue: unsupported,
    verifyWebhook: () => false,
    parseWebhook: () => [],
    cloneUrl: () => {
      throw new ProviderError('unsupported', 'Lokale Repositories haben keine Clone-Adresse.');
    },
  };
}
