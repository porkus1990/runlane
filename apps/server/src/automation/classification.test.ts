import { afterEach, beforeEach, expect, test } from 'vitest';
import { defaultAutomationPolicy, type AutomationPolicy } from '@runlane/shared/automation';
import type { Card } from '@runlane/shared';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';
import { tick } from './service.ts';
import { claimAllowed } from './store.ts';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness({ RUNLANE_EMBEDDED_RUNNER: '0' });
});
afterEach(async () => {
  await h?.close();
});
const path = (c: Card) => '/api/cards/' + c.id + '/automation';
async function start(c: Card, patch: Partial<AutomationPolicy> = {}) {
  const saved = await h.app.inject({
    method: 'PUT',
    url: '/api/projects/demo/automation',
    cookies: h.cookies,
    payload: {
      ...defaultAutomationPolicy,
      mode: 'pr',
      budget_usd: 1,
      ...patch,
    },
  });
  expect(saved.statusCode, saved.body).toBe(200);
  return h.api('POST', path(c), {
    action: 'start',
    policy_version: 1,
    version: 0,
    operation_id: 'start',
    updated_at: c.updated_at,
  });
}
function sweep(c: Card) {
  const a = h.app.ctx.repos.automation;
  a.update(a.byCard(c.id)!.id, { due: '2000' });
  tick(h.app.ctx);
}
async function rule() {
  const url = '/api/projects/demo/knowledge';
  const { entry } = await h.api('POST', url, {
    operation_id: 'new',
    action: 'create',
    content: {
      type: 'requirements',
      title: 'Runlane: code',
      mandatory: true,
      source: { type: 'manual', reference: 'Team' },
      text: '- [ ] [ci:build]',
    },
  });
  await h.api('POST', url, {
    operation_id: 'confirm',
    action: 'confirm',
    entry_id: entry.entry_id,
    base_version: 1,
  });
}

test('confirmed checklist enriches the real order and starts directly without a suggestion run', async () => {
  await rule();
  const c = await h.card();
  const host = h.host();
  await start(c, { suggest_missing: true });
  const run = await h.service.claim(host);
  expect(run?.card.id).toBe(c.id);
  expect(run?.card.acceptance).toBe('- [ ] [ci:build]');
  expect(h.app.ctx.repos.runs.list()).toHaveLength(1);
});

test('one question for a contradiction, including after 100 subsequent decisions', async () => {
  await rule();
  const c = await h.card({ acceptance: '- [ ] [ci:other]' });
  const state = await start(c);
  expect(state.intent.reason).toBe('classification_conflict');
  for (let i = 0; i < 100; i++) sweep(c);
  expect(h.events(c.id).filter((e) => e.type === 'automation.classification')).toHaveLength(1);
  expect((await h.api('GET', path(c))).sources.classification.question).toBeTruthy();
  expect(h.runsOf(c.id)).toHaveLength(0);
});

test('missing budget or product rights never prompt a model', async () => {
  const c = await h.card();
  expect((await start(c, { suggest_missing: true, budget_usd: 0 })).intent.reason).toBe(
    'classification_budget',
  );
  const other = await h.card({ body: 'Produktentscheidung offen: A oder B?' });
  const state = await h.api('POST', path(other), {
    action: 'start',
    version: 0,
    operation_id: 'second',
    policy_version: 1,
    updated_at: other.updated_at,
  });
  expect(state.intent.reason).toBe('classification_unclear');
  expect(h.app.ctx.repos.runs.list()).toEqual([]);
});

test.each([true, false])(
  'one bounded, read-only proposal with validated output (valid=%s)',
  async (valid) => {
    const c = await h.card();
    const host = h.host();
    const initial = await start(c, { suggest_missing: true });
    expect(initial.intent.reason).toBe('classification_running');
    sweep(c);
    const work = (await h.service.claim(host))!;
    expect(work.card.fields).toMatchObject({ runlane_report_only: true, runlane_read_only: true });
    expect(work.card.agent_config.max_cost_usd).toBe(0.1);
    expect(work.mcp_config).toMatchObject({ runlane_restrict: 'no_shell' });
    expect(claimAllowed(h.app.ctx, { ...work.card, body: 'modified' }, work.run)).toBe(false);
    expect(
      claimAllowed(
        h.app.ctx,
        { ...work.card, agent_config: { ...work.card.agent_config, profile: 'reviewer' } },
        work.run,
      ),
    ).toBe(false);
    const result = {
      summary: JSON.stringify({
        kind: 'code',
        goal: 'pr',
        capabilities: ['tests'],
        assumptions: ['Beispiel'],
        question: null,
        ...(valid ? {} : { admin: true }),
      }),
      suggested_criteria: ['Neuer Test besteht'],
    };
    h.service.report(work.run.id, result);
    await h.finish(host, work.run, { result });
    sweep(c);
    sweep(c);
    const current = await h.api('GET', path(c));
    expect(current.intent.reason).toBe(valid ? 'classification_review' : 'classification_unclear');
    expect(current.sources.classification.criteria).toEqual(valid ? ['Neuer Test besteht'] : []);
    expect(current.sources.classification.question).toBeTruthy();
    expect(h.app.ctx.repos.cards.get(c.id)!.acceptance).toBe('');
    expect(h.app.ctx.repos.runs.list()).toHaveLength(1);
    expect(h.runsOf(c.id)).toHaveLength(0);
  },
);
