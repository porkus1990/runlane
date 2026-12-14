import { RUNNER_LOST_AFTER_MS, onPath } from '@werkbank/runner-core';
import type { Runner } from '@werkbank/shared';
import { claudeLogin } from '../connections/claude-login.ts';
import { codexLogin } from '../connections/codex-login.ts';
import type { AppContext } from '../context.ts';
import type { AgentSnapshot } from './schema.ts';

const CACHE_MS = 15_000;
const logins = {
  'codex-cli': { program: 'codex', check: codexLogin },
  'claude-code': { program: 'claude', check: claudeLogin },
} as const;
type Executor = keyof typeof logins;
type Login<E extends Executor> = Extract<AgentSnapshot, { executor: E }>['login'];
interface CacheEntry {
  value: Promise<AgentSnapshot['login']>;
  expiresAt: number;
}
const cache = new WeakMap<AppContext, Map<Executor, CacheEntry>>();

function cachedLogin<E extends Executor>(ctx: AppContext, executor: E): Promise<Login<E>> {
  let contextCache = cache.get(ctx);
  if (!contextCache) cache.set(ctx, (contextCache = new Map()));
  const cached = contextCache.get(executor);
  if (cached && Date.now() < cached.expiresAt) return cached.value as Promise<Login<E>>;

  const spec = logins[executor];
  const entry = {
    value: Promise.resolve()
      .then(() => {
        if (!onPath(spec.program)) return 'unavailable' as const;
        return spec.check();
      })
      .catch(() => 'unknown' as const) as Promise<Login<E>>,
    expiresAt: Infinity,
  };
  contextCache.set(executor, entry);
  void entry.value.then(() => {
    entry.expiresAt = Date.now() + CACHE_MS;
  });
  return entry.value;
}

function status(runner: Runner, now: number): Runner['status'] {
  const seen = Date.parse(runner.last_seen_at ?? '');
  return Number.isFinite(seen) && seen <= now && now - seen < RUNNER_LOST_AFTER_MS
    ? runner.status
    : 'offline';
}

async function summarize<E extends Executor>(
  ctx: AppContext,
  executor: E,
  runners: Runner[],
  now: number,
): Promise<{ executor: E; online: number; busy: number; offline: number; login: Login<E> }> {
  const counts = { online: 0, busy: 0, offline: 0 };
  let local = false;
  let localAvailable = false;
  for (const runner of runners) {
    const presence = status(runner, now);
    const supports = runner.capabilities.executors.includes(executor);
    if (supports) counts[presence]++;
    if (runner.kind === 'embedded' && presence !== 'offline') {
      local = true;
      localAvailable ||= supports;
    }
  }
  const login = localAvailable
    ? await cachedLogin(ctx, executor)
    : ((local ? 'unavailable' : 'unknown') as Login<E>);
  return { executor, ...counts, login };
}

export function readAgents(ctx: AppContext, now = Date.now()): Promise<AgentSnapshot[]> {
  const runners = ctx.repos.runners.list();
  return Promise.all([
    summarize(ctx, 'codex-cli', runners, now),
    summarize(ctx, 'claude-code', runners, now),
  ]);
}
