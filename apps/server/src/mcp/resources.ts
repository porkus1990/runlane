/**
 * `acquire`/`release` of the agents (PLAN 6.5 step 4). The server keeps one set of semaphores per
 * runner, with the limits that runner announced; everything a run holds is freed when its agent
 * ends. Locks are in memory: a server restart frees them.
 */
import { Semaphores } from '@werkbank/runner-core';
import type { Run } from '@werkbank/shared';
import type { AppContext } from '../context.ts';

export type AcquireResult = 'acquired' | 'held' | 'busy';

export class ResourceLocks {
  #ctx: AppContext;
  #runners = new Map<string, { limits: Record<string, number>; semaphores: Semaphores }>();
  /** run id → resource → release function. */
  #held = new Map<string, Map<string, () => void>>();

  constructor(ctx: AppContext) {
    this.#ctx = ctx;
  }

  async acquire(run: Run, resource: string, signal: AbortSignal): Promise<AcquireResult> {
    if (this.#held.get(run.id)?.has(resource)) return 'held';
    let release: () => void;
    try {
      release = await this.#of(run.runner_id!).acquire(resource, run.id, signal);
    } catch (error) {
      if (signal.aborted) return 'busy';
      throw error;
    }
    const held = this.#held.get(run.id) ?? new Map<string, () => void>();
    // A parallel call of the same run got it first.
    if (held.has(resource)) release();
    else this.#held.set(run.id, held.set(resource, release));
    return 'acquired';
  }

  release(run: Run, resource: string): boolean {
    const release = this.#held.get(run.id)?.get(resource);
    if (!release) return false;
    this.#held.get(run.id)!.delete(resource);
    release();
    return true;
  }

  releaseRun(run: Run): void {
    this.#held.delete(run.id);
    if (run.runner_id) this.#runners.get(run.runner_id)?.semaphores.releaseHolder(run.id);
  }

  #of(runnerId: string): Semaphores {
    let entry = this.#runners.get(runnerId);
    if (!entry) {
      const limits: Record<string, number> = {};
      entry = { limits, semaphores: new Semaphores(limits) };
      this.#runners.set(runnerId, entry);
    }
    // The semaphores read this object, so changed limits of the runner take effect.
    for (const key of Object.keys(entry.limits)) delete entry.limits[key];
    Object.assign(entry.limits, this.#ctx.repos.runners.get(runnerId)?.limits.resources);
    return entry.semaphores;
  }
}

const locks = new WeakMap<AppContext, ResourceLocks>();

export function resourceLocks(ctx: AppContext): ResourceLocks {
  let found = locks.get(ctx);
  if (!found) locks.set(ctx, (found = new ResourceLocks(ctx)));
  return found;
}
