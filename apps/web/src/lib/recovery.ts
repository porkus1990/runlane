import { ApiRequestError } from './api.ts';

export function recoveryFor(error: unknown) {
  const code = error instanceof ApiRequestError ? error.code : '';
  const status = error instanceof ApiRequestError ? error.status : null;
  if (status === 401) return { code, kind: 'session', target: '/login', canRetry: false };
  if (status === 403) return { code, kind: 'access', canRetry: false };
  if (status === 0) return { code, kind: 'network', canRetry: true };
  if (code === 'git.pr_changed') return { code, kind: 'review', canRetry: false };
  if (code === 'runs.runner_offline')
    return { code, kind: 'runner', target: '/agents', canRetry: false };
  if (code === 'runs.daily_limit')
    return { code, kind: 'limit', target: '/agents', canRetry: false };
  if (code === 'runs.external_unknown') return { code, kind: 'external', canRetry: false };
  if (code === 'runs.not_ready') return { code, kind: 'card', canRetry: false };
  return { code, kind: 'unknown', target: '/system', canRetry: true };
}
