import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';
import { ApiRequestError } from './api.ts';

/** An expired session anywhere sends the user back to the login page. */
function onError(error: unknown) {
  if (error instanceof ApiRequestError && error.code === 'auth.required') {
    queryClient.clear();
    if (location.pathname !== '/login') location.assign('/login');
  }
}

export const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: (count, error) =>
        count < 2 && !(error instanceof ApiRequestError && error.status < 500),
    },
  },
});
