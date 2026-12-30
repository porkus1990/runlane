import { join } from 'node:path';
import { expect, test } from 'vitest';
import { openDatabase } from '@runlane/db';
import { defaultAutomationPolicy } from '@runlane/shared/automation';
import { buildApp } from '../app.ts';
import { createRunHarness } from '../testing/runs.ts';
import { automationMetrics } from './metrics.ts';
import { decide, type Inputs } from './decision.ts';
import { command, savePolicy, tick } from './service.ts';

const cases: [Partial<Inputs>, string][] = [
  [{}, 'queued'],
  [{ missing: 'missing_fields' }, 'missing_fields'],
  [{ missing: 'scope' }, 'scope'],
  [{ missing: 'repository' }, 'repository'],
  [{ stop: 'expired' }, 'expired'],
  [{ stop: 'paused' }, 'paused'],
  [{ stop: 'policy_changed' }, 'policy_changed'],
  [{ stop: 'source_changed' }, 'source_changed'],
  [{ stop: 'revoked', capacity: null }, 'revoked'],
  [{ stop: 'changed', status: 'running' }, 'changed'],
  [{ unresolved: true }, 'external_unknown'],
  [{ status: 'failed', unresolved: true, unfinished: true }, 'open_points'],
  [{ status: 'succeeded', unresolved: true }, 'external_unknown'],
  [{ capacity: 'budget' }, 'budget'],
  [{ dependencies: 'dependency' }, 'dependency'],
  [{ dependencies: 'dependency_missing' }, 'dependency_missing'],
  [{ status: 'needs_input' }, 'question'],
  [{ status: 'awaiting_approval' }, 'approval'],
  [{ status: 'cancelled' }, 'cancelled'],
  [{ status: 'failed' }, 'failed'],
  [{ status: 'timed_out' }, 'failed'],
  [{ status: 'running' }, 'running'],
  [{ status: 'queued' }, 'queued'],
  [{ status: 'queued', capacity: 'offline' }, 'offline'],
  [{ status: 'succeeded', children: 'children' }, 'children'],
  [{ status: 'succeeded', children: 'child_limit' }, 'child_limit'],
  [{ status: 'succeeded' }, 'review_pending'],
  [
    { status: 'succeeded', quality: { action: 'decision', reason: 'merge_unverified' } },
    'merge_unverified',
  ],
  [
    { status: 'succeeded', quality: { action: 'decision', reason: 'criteria_open' } },
    'criteria_open',
  ],
  [
    { status: 'succeeded', quality: { action: 'wait', reason: 'checks_pending' } },
    'checks_pending',
  ],
  [
    { status: 'succeeded', quality: { action: 'done', reason: 'result_confirmed' } },
    'result_confirmed',
  ],
  [
    { status: 'succeeded', quality: { action: 'decision', reason: 'release_unhealthy' } },
    'release_unhealthy',
  ],
  [{ status: 'succeeded', quality: { action: 'merge', reason: 'merge_ready' } }, 'merge_forbidden'],
];
test.each(cases)('shadow decisions never grant an effect %#', (values, reason) => {
  const inputs: Inputs = {
    policy: { ...defaultAutomationPolicy, mode: 'observe' },
    status: null,
    stop: null,
    unresolved: false,
    missing: null,
    dependencies: null,
    capacity: null,
    children: null,
    ...values,
  };
  expect(decide(inputs)).toEqual({ state: 'observed', reason });
  expect(decide({ ...inputs, policy: defaultAutomationPolicy }).effect).toBeUndefined();
});

test('ten projects, 1000 pre-existing cards, replay and two real server restarts', async () => {
  const h = await createRunHarness({ RUNLANE_EMBEDDED_RUNNER: '0' });
  const { ctx } = h.app;
  try {
    for (let i = 1; i < 10; i++)
      await h.api('POST', '/api/projects', { slug: 'pilot-' + i, name: 'Pilot ' + i });
    const owner = 'user:' + ctx.repos.users.list().find((u) => u.role === 'owner')!.id;
    const projects = ctx.repos.projects.list();
    expect(projects).toHaveLength(10);
    ctx.db.transaction(() => {
      for (const project of projects) {
        const column_id = ctx.repos.columns.listByProject(project.id)[0]!.id;
        for (let i = 0; i < 100; i++)
          ctx.repos.cards.create({
            project_id: project.id,
            column_id,
            title: 'Altbestand ' + i,
            body: 'Recherche',
            kind: 'research',
            agent_config: { executor: 'fake' },
          });
      }
    });
    const samples: number[] = [];
    const idle = (enabled: boolean) => {
      const times: number[] = [];
      for (let attempt = 0; attempt < 100; attempt++) {
        const start = performance.now();
        tick(ctx);
        const snapshot = ctx.repos.automation.inProjects(projects.map((p) => p.id));
        times.push(performance.now() - start);
        expect(snapshot).toHaveLength(0);
      }
      times.sort((a, b) => a - b);
      console.info('pilot enabled=%s idleP95=%d idleMax=%d', enabled, times[94], times[99]);
      expect(times[94]).toBeLessThan(2000);
    };
    idle(false);
    for (const project of projects) {
      const start = performance.now();
      savePolicy(ctx, project, owner, { ...defaultAutomationPolicy, mode: 'pr', pickup: false });
      tick(ctx);
      samples.push(performance.now() - start);
    }
    idle(true);
    expect(ctx.repos.runs.list()).toHaveLength(0);
    expect(ctx.repos.automation.due('9999', 100)).toHaveLength(0);
    const project = ctx.repos.projects.findBySlug('demo')!;
    const [a, b] = ctx.repos.cards.listByProject(project.id);
    ctx.repos.cards.update(b!.id, { depends_on: [a!.id] });
    const selected = ctx.repos.cards.get(b!.id)!;
    const request = {
      action: 'start' as const,
      version: 0,
      policy_version: 1,
      operation_id: 'intent-before-restart',
      updated_at: selected.updated_at,
    };
    command(ctx, selected.id, owner, request);
    // The server stops before the event is delivered or the first sweep runs.
    const path = join(h.box.root, 'pilot.sqlite');
    await ctx.db.$client.backup(path);
    for (let round = 0; round < 2; round++) {
      const db = openDatabase(path);
      const app = await buildApp({ db, config: ctx.config });
      try {
        await app.ready();
        const local = app.ctx;
        const orders = local.repos.automation;
        expect(local.repos.runs.list()).toHaveLength(0);
        expect(orders.byCard(selected.id)?.intent.reason).toBe('dependency');
        if (round === 1) {
          const column = local.repos.columns
            .listByProject(project.id)
            .find((c) => c.role === 'done')!;
          local.repos.cards.update(a!.id, { column_id: column.id });
          for (let i = 0; i < 100; i++) {
            const start = performance.now();
            command(local, selected.id, owner, request);
            orders.update(orders.byCard(selected.id)!.id, { due: '2000' });
            tick(local);
            samples.push(performance.now() - start);
          }
          expect(local.repos.runs.list()).toHaveLength(1);
          expect(local.repos.runs.list()[0]?.card_id).toBe(selected.id);
          expect(automationMetrics(local)).toContain('runlane_automation_manual_moves 0');
          expect(automationMetrics(local)).not.toContain(selected.id);
        }
      } finally {
        await app.close();
        db.$client.close();
      }
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.ceil(samples.length * 0.95) - 1]!;
    console.info('pilot milliseconds p95=%d max=%d', p95, samples.at(-1));
    expect(p95).toBeLessThan(2000);
  } finally {
    await h.close();
  }
}, 90000);
