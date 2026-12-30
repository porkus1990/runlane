import { join } from 'node:path';
import { availableParallelism, arch, platform } from 'node:os';
import { expect, test } from 'vitest';
import { openDatabase, createRepositories } from '@runlane/db';
import { defaultAutomationPolicy } from '@runlane/shared/automation';
import { createRunHarness } from '../testing/runs.ts';
import { command, savePolicy, tick } from './service.ts';
import { guard, claimAllowed } from './store.ts';
import { atomically } from '../runs/transitions.ts';
import { scheduler, SCHEDULE_JOB } from '../schedule/scheduler.ts';

test('RA41 100 committed boundaries for crash, replay, revoked permission, exhausted budget and unknown writes', async () => {
  const h = await createRunHarness({ RUNLANE_EMBEDDED_RUNNER: '0' });
  try {
    const path = join(h.box.root, 'cuts.db');
    const base = h.app.ctx;
    const owner = 'user:' + base.repos.users.list().find((u) => u.role === 'owner')!.id;
    const project = base.repos.projects.findBySlug('demo')!;
    const card = await h.card({ kind: 'research' });
    savePolicy(base, project, owner, { ...defaultAutomationPolicy, mode: 'auto' });
    const request = {
      action: 'start' as const,
      version: 0,
      policy_version: 1,
      operation_id: 'stable-request',
      updated_at: card.updated_at,
    };
    await base.db.$client.backup(path);
    const reopen = () => {
      const db = openDatabase(path);
      return { ...base, db, repos: createRepositories(db) };
    };
    let x = reopen();
    try {
      // A crash before transaction commit must lose neither a due job nor the ability to retry it.
      for (let i = 0; i < 100; i++) {
        expect(() =>
          atomically(x, () => {
            command(x, card.id, owner, request);
            tick(x);
            throw Error('interrupted');
          }),
        ).toThrow('interrupted');
        expect(x.repos.runs.list()).toHaveLength(0);
        expect(x.repos.automation.byCard(card.id)).toBeFalsy();
      }
      command(x, card.id, owner, request);
      for (let i = 0; i < 100; i++) {
        x.db.$client.close();
        x = reopen();
        const a = x.repos.automation;
        const m = a.byCard(card.id)!;
        expect(m?.intent.version).toBe(1);
        const scenario = (block: () => void, reason: string) => {
          x.db.$client.exec('SAVEPOINT failure');
          try {
            block();
            command(x, card.id, owner, request);
            tick(x);
            expect(a.byCard(card.id)?.intent.reason).toBe(reason);
            expect(x.repos.runs.list()).toHaveLength(0);
          } finally {
            x.db.$client.exec('ROLLBACK TO failure; RELEASE failure');
          }
        };
        scenario(() => x.repos.settings.setValue('daily_budget_usd', 0), 'budget');
        scenario(
          () =>
            x.repos.cardEvents.create({
              card_id: card.id,
              type: 'external_started',
              actor: 'system',
              payload: { tool: 'send' },
            }),
          'external_unknown',
        );
        scenario(() => x.repos.settings.setValue('automation_paused', true), 'paused');
        x.db.$client.exec('SAVEPOINT revoke');
        try {
          x.repos.users.update(owner.slice(5), { must_change_password: true });
          expect(() => command(x, card.id, owner, request)).toThrow();
          tick(x);
          expect(a.byCard(card.id)?.intent.reason).toBe('revoked');
          expect(x.repos.runs.list()).toHaveLength(0);
        } finally {
          x.db.$client.exec('ROLLBACK TO revoke; RELEASE revoke');
        }
      }
      tick(x);
      const id = x.repos.automation.byCard(card.id)!.intent.run_id!;
      for (let i = 0; i < 100; i++) {
        x.db.$client.close();
        x = reopen();
        const a = x.repos.automation;
        const row = a.byCard(card.id)!;
        a.update(row.id, { due: '2000' });
        command(x, card.id, owner, request);
        tick(x);
        const receipts = a.spending(row.root_id);
        expect(receipts).toHaveLength(2);
        expect(receipts.filter((op) => op.run_id).map((op) => op.run_id)).toEqual([id]);
        expect(receipts.filter((op) => op.state === 'applied')).toHaveLength(1);
        expect(x.repos.runs.list().map((r) => r.id)).toEqual([id]);
        const r = x.repos.runs.get(id)!;
        expect(claimAllowed(x, card, r)).toBe(true);
        x.repos.settings.setValue('automation_paused', true);
        expect(claimAllowed(x, card, r)).toBe(false);
        x.repos.settings.setValue('automation_paused', false);
      }
    } finally {
      x.db.$client.close();
    }
  } finally {
    await h.close();
  }
}, 180000);

test('RA43 paired local bursts, 10 projects x 100 cards and identical one-shot inputs with automation off/on', async () => {
  const h = await createRunHarness({ RUNLANE_EMBEDDED_RUNNER: '0' });
  try {
    const ctx = h.app.ctx;
    const { repos } = ctx;
    const owner = 'user:' + repos.users.list().find((u) => u.role === 'owner')!.id;
    for (let i = 1; i < 10; i++)
      await h.api('POST', '/api/projects', { name: 'Burst ' + i, slug: 'burst-' + i });
    const projects = repos.projects.list();
    const at = new Date(Date.now() - 1000).toISOString();
    const cards = atomically(ctx, () =>
      projects.map((project) => {
        const column_id = repos.columns.listByProject(project.id)[0]!.id;
        const rows = Array.from({ length: 100 }, (_, i) =>
          repos.cards.create({
            project_id: project.id,
            column_id,
            title: 'Ticket ' + i,
            body: 'Recherche',
            kind: 'research',
            agent_config: { executor: 'fake' },
            ...(i === 0 ? { schedule: { at } } : {}),
          }),
        );
        return rows[0]!;
      }),
    );
    const clock = scheduler(ctx);
    clock.sync();
    expect(repos.jobs.listByType(SCHEDULE_JOB)).toHaveLength(10);
    const samples = [[] as number[], [] as number[]];
    for (let i = 0; i < 24; i++) {
      for (const enabled of i % 2 === 0 ? [0, 1] : [1, 0]) {
        ctx.db.$client.exec('SAVEPOINT burst');
        try {
          if (enabled)
            for (const project of projects)
              savePolicy(ctx, project, owner, { ...defaultAutomationPolicy, mode: 'auto' });
          const start = performance.now();
          if (enabled)
            for (const c of cards)
              command(ctx, c.id, owner, {
                action: 'start',
                policy_version: 1,
                version: 0,
                operation_id: c.id,
                updated_at: c.updated_at,
              });
          clock.tick();
          tick(ctx);
          // The regular board enqueues its run through the post-commit card-entered hook.
          await new Promise<void>((resolve) => queueMicrotask(resolve));
          const assigned = repos.automation.inProjects(projects.map((p) => p.id));
          expect(assigned).toHaveLength(enabled ? 10 : 0);
          const runs = repos.runs.list();
          samples[enabled]!.push(performance.now() - start);
          expect(runs).toHaveLength(10);
          expect(new Set(runs.map((r) => r.card_id))).toEqual(new Set(cards.map((c) => c.id)));
          for (const m of assigned) {
            const c = repos.cards.get(m.card_id)!;
            expect(
              guard(ctx, m, c, repos.automation.policies.get(m.project_id)!.policy),
            ).toBeNull();
            expect(
              repos.automation
                .spending(m.root_id)
                .filter((op) => op.run_id)
                .map((op) => op.run_id),
            ).toEqual([m.intent.run_id]);
            expect(repos.automation.inProjects([m.project_id]).map((v) => v.card_id)).toEqual([
              c.id,
            ]);
          }
        } finally {
          ctx.db.$client.exec('ROLLBACK TO burst; RELEASE burst');
        }
      }
    }
    const timings = samples.map((s, index) => {
      s.sort((a, b) => a - b);
      const p95 = s[Math.ceil(s.length * 0.95) - 1]!;
      console.info(
        'RA43 ' +
          JSON.stringify({
            platform: platform(),
            arch: arch(),
            cpu: availableParallelism(),
            enabled: Boolean(index),
            batches: s.length,
            p50: s[11],
            p95,
            max: s.at(-1),
            slowest: s.slice(-2),
          }),
      );
      return p95;
    });
    for (const p95 of timings) expect(p95).toBeLessThan(2000);
  } finally {
    await h.close();
  }
}, 180000);
