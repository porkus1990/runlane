import { QueryClient } from '@tanstack/react-query';
import { expect, test } from 'vitest';
import { dismissAccessRevoked } from './access-revoked.ts';
import { ApiRequestError } from './api.ts';
import { handleAccessDenied, projectSlugOf, queryClient } from './query.ts';

test('project slugs come from board, card and card-run keys only', () => {
  expect(projectSlugOf(['board', 'alpha'])).toBe('alpha');
  expect(projectSlugOf(['card', 'ALPHA-12'])).toBe('alpha');
  expect(projectSlugOf(['runs', 'card', 'ALPHA-12'])).toBe('alpha');
  expect(projectSlugOf(['auth', 'me'])).toBeNull();
  expect(projectSlugOf(['runs', 'run', 'x'])).toBeNull();
});

test('a 403 clears the cache of that project only and refreshes the user', async () => {
  const client = new QueryClient();
  client.setQueryData(['board', 'alpha'], { x: 1 });
  client.setQueryData(['card', 'ALPHA-1'], { x: 1 });
  client.setQueryData(['runs', 'card', 'ALPHA-1'], { x: 1 });
  client.setQueryData(['runs', 'project', 'p1'], { x: 1 });
  client.setQueryData(['board', 'beta'], { x: 2 });
  client.setQueryData(['card', 'BETA-1'], { x: 2 });
  client.setQueryData(['auth', 'me'], { id: 'u' });
  handleAccessDenied(client, 'alpha');
  expect(client.getQueryData(['board', 'alpha'])).toBeUndefined();
  expect(client.getQueryData(['card', 'ALPHA-1'])).toBeUndefined();
  expect(client.getQueryData(['runs', 'card', 'ALPHA-1'])).toBeUndefined();
  expect(client.getQueryData(['runs', 'project', 'p1'])).toBeUndefined();
  expect(client.getQueryData(['board', 'beta'])).toEqual({ x: 2 });
  expect(client.getQueryData(['card', 'BETA-1'])).toEqual({ x: 2 });
  expect(client.getQueryState(['auth', 'me'])?.isInvalidated).toBe(true);
  dismissAccessRevoked();
});

test('a failing project query with status 403 triggers the cleanup through the global cache', async () => {
  queryClient.setQueryData(['card', 'GAMMA-2'], { x: 1 });
  await queryClient
    .fetchQuery({
      queryKey: ['board', 'gamma'],
      queryFn: () => Promise.reject(new ApiRequestError(403, 'auth.forbidden')),
      retry: false,
    })
    .catch(() => undefined);
  expect(queryClient.getQueryData(['card', 'GAMMA-2'])).toBeUndefined();
  dismissAccessRevoked();
});

test('a project that was never readable is not reported as withdrawn', async () => {
  queryClient.setQueryData(['card', 'DELTA-1'], undefined);
  queryClient.setQueryData(['auth', 'me'], { id: 'u' });
  await queryClient
    .fetchQuery({
      queryKey: ['board', 'epsilon'],
      queryFn: () => Promise.reject(new ApiRequestError(403, 'auth.forbidden')),
      retry: false,
    })
    .catch(() => undefined);
  expect(queryClient.getQueryState(['board', 'epsilon'])?.status).toBe('error');
  expect(queryClient.getQueryState(['auth', 'me'])?.isInvalidated).toBe(false);
});
