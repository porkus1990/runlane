import { setImmediate as flush } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { createRepositories } from '@runlane/db';
import type { AppContext } from '../context.ts';
import { createRunHarness } from '../testing/runs.ts';
import { commission, revision, previous } from '../testing/quality.ts';
import { gitService } from '../git/service.ts';
import { runService } from '../runs/service.ts';
import { repairCi } from '../runs/repair.ts';
import { mergeApproved } from './quality.ts';
import { hash } from './store.ts';
import { tick } from './service.ts';

/** Use a real order and SQLite state. Restart the services and repositories at each cut.
 * Savepoints only reset the fixture BETWEEN trials. No VM, disk or Git clone per trial. */
test('RA41 100 repetitions per CI, merge, outage, authority and reconciliation ordering', async () => {
  const h = await createRunHarness({ RUNLANE_EMBEDDED_RUNNER: '0' });
  try {
    h.defaults({ ci_repair: true });
    const { ctx, current, card, provider, run, policy, git } = await commission(h, 'merge');
    const read = provider.pullProof!;
    let writes = 0,
      foreignHead = false,
      baseChanged = false,
      unknown = false;
    let interrupt = () => {};
    provider.pullProof = async (ref, n) => {
      if (unknown) throw Error('offline');
      const p = await read(ref, n);
      interrupt();
      return {
        ...p,
        protectedMerge: true,
        baseSha: baseChanged ? '8'.repeat(40) : previous,
        pull: { ...p.pull, head_sha: foreignHead ? '7'.repeat(40) : p.pull.head_sha },
      };
    };
    provider.mergeProtected = async (_ref, n) => {
      writes++;
      provider.merge(n);
      unknown = true;
      throw Error('ack lost');
    };
    await git.sync();
    const restart = () => {
      const fresh = { ...ctx, repos: createRepositories(ctx.db) };
      gitService(fresh).setProviderFactory(() => provider);
      return fresh;
    };
    const order = (x = ctx) => x.repos.automation.byCard(card.id)!;
    const sweep = (x: AppContext) => {
      x.repos.automation.update(order(x).id, { due: '2000' });
      tick(x);
    };
    const key = 'merge:' + hash([card.project_id, card.id, revision, current().pr?.url, 'main']);
    const attempt = () => mergeApproved(restart(), current(), run, policy, () => true);
    const c = ctx.db.$client;
    async function trial(body: () => Promise<void>) {
      c.exec('SAVEPOINT fault_case');
      writes = 0;
      foreignHead = false;
      baseChanged = false;
      unknown = false;
      interrupt = () => {};
      provider.pulls[0]!.state = 'open';
      try {
        await body();
        expect(order(restart()).card_id).toBe(card.id);
      } finally {
        c.exec('ROLLBACK TO fault_case; RELEASE fault_case');
      }
    }
    for (let i = 0; i < 100; i++) {
      await trial(async () => {
        // Crash just after durable reservation and before any response or known effect.
        ctx.repos.automation.operations.create({
          card_id: card.id,
          root_id: order().root_id,
          operation: key,
          state: 'pending',
          fingerprint: order().scope_hash,
        });
        sweep(restart());
        sweep(restart());
        await flush();
        expect(order().intent.reason).toBe('merge_unverified');
        expect(writes).toBe(0);
      });
      await trial(async () => {
        // Interleaving before callback, then an unavailable host, then webhook and fresh read.
        sweep(restart());
        sweep(restart());
        await flush();
        expect(writes).toBe(1);
        expect(current().pr?.state).toBe('open');
        unknown = false;
        const fresh = restart();
        await gitService(fresh).sync();
        sweep(fresh);
        sweep(restart());
        await flush();
        expect(writes).toBe(1);
        expect(order().intent.state).toBe('done');
        expect(current().pr?.state).toBe('merged');
      });
      await trial(async () => {
        // Revocation between the final provider read and the actual write.
        interrupt = () => {
          const m = order();
          ctx.repos.automation.update(m.id, { intent: { ...m.intent, state: 'revoked' } });
        };
        await attempt();
        await attempt();
        expect(writes).toBe(0);
        expect(order().intent.state).toBe('revoked');
      });
      await trial(async () => {
        // Unknown charge exhausts the envelope until the run can be reconciled.
        ctx.repos.automation.operations.create({
          card_id: card.id,
          root_id: order().root_id,
          operation: 'run:unconfirmed',
          run_id: 'unconfirmed',
          state: 'pending',
          fingerprint: order().scope_hash,
        });
        await attempt();
        await attempt();
        expect(writes).toBe(0);
      });
      await trial(async () => {
        foreignHead = true;
        await attempt();
        await attempt();
        expect(writes).toBe(0);
      });
      await trial(async () => {
        baseChanged = true;
        await attempt();
        expect(writes).toBe(0);
      });
      await trial(async () => {
        const stale = '5'.repeat(40);
        for (const sha of [stale, revision, revision, stale, revision]) {
          const x = restart();
          repairCi(x, runService(x), card.id, sha, [{ name: 'build', url: null }]);
        }
        expect(h.runsOf(card.id)).toHaveLength(2);
        expect(h.events(card.id).filter((e) => e.type === 'ci_repair')).toHaveLength(1);
        expect(order().intent.run_id).toBe(h.runsOf(card.id).at(-1)?.id);
        await attempt();
        expect(writes).toBe(0);
      });
      await trial(async () => {
        const x = restart();
        repairCi(x, runService(x), card.id, revision, [{ name: 'service unavailable', url: null }]);
        const y = restart();
        repairCi(y, runService(y), card.id, revision, [{ name: 'build', url: null }]);
        expect(h.runsOf(card.id)).toHaveLength(1);
      });
    }
  } finally {
    await h.close();
  }
}, 300_000);
