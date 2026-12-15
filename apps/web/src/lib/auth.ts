import { queryOptions } from '@tanstack/react-query';
import type { PublicUser } from '@werkbank/shared';
import { api } from './api.ts';

export const meQuery = queryOptions({
  queryKey: ['auth', 'me'],
  queryFn: () => api<{ user: PublicUser }>('/auth/me').then((r) => r.user),
  staleTime: 5 * 60_000,
});

export const statusQuery = queryOptions({
  queryKey: ['auth', 'status'],
  queryFn: () =>
    api<{ setup_required: boolean; oidc?: boolean; required?: boolean }>('/auth/status'),
  staleTime: 0,
});
