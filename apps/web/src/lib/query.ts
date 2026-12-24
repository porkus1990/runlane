import { MutationCache, QueryCache, QueryClient, type QueryKey } from '@tanstack/react-query';
import { reportAccessRevoked } from './access-revoked.ts';
import { ApiRequestError } from './api.ts';

/** An expired session anywhere sends the user back to the login page. */
export function redirectToLogin(): void {
  queryClient.clear();
  if (location.pathname !== '/login') location.assign('/login');
}

const refSlug = (ref: unknown) =>
  typeof ref === 'string' ? ref.toLowerCase().replace(/-\d+$/, '') : null;

/** Project slug behind a project-scoped query key (board, card, card runs), else null. */
export function projectSlugOf(key: QueryKey): string | null {
  if (key[0] === 'board' && typeof key[1] === 'string') return key[1];
  if (key[0] === 'card') return refSlug(key[1]);
  if (key[0] === 'runs' && key[1] === 'card') return refSlug(key[2]);
  return null;
}

/** Drops everything cached for a project once the server refuses it, and tells the user. */
export function handleAccessDenied(client: QueryClient, slug: string): void {
  client.removeQueries({
    predicate: (query) => {
      const key = query.queryKey;
      return projectSlugOf(key) === slug || (key[0] === 'runs' && key[1] === 'project');
    },
  });
  void client.invalidateQueries({ queryKey: ['auth', 'me'] });
  void client.invalidateQueries({ queryKey: ['projects'] });
  reportAccessRevoked();
}

function onError(error: unknown) {
  if (error instanceof ApiRequestError && error.code === 'auth.required') redirectToLogin();
}

function onQueryError(error: unknown, query: { queryKey: QueryKey }) {
  onError(error);
  if (error instanceof ApiRequestError && error.status === 403) {
    const slug = projectSlugOf(query.queryKey);
    // Only what was readable can be withdrawn; otherwise the page says "no access" itself.
    if (slug && hasRead(queryClient, slug)) handleAccessDenied(queryClient, slug);
  }
}

/** Whether anything of the project is cached. */
const hasRead = (client: QueryClient, slug: string): boolean =>
  client
    .getQueryCache()
    .findAll({ predicate: (query) => projectSlugOf(query.queryKey) === slug })
    .some((query) => query.state.data !== undefined);

export const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError: onQueryError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (count, error) =>
        count < 2 && !(error instanceof ApiRequestError && error.status < 500),
    },
  },
});
