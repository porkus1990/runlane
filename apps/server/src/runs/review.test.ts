/** P4-5: the review gets the code and reports into the reviewed card. */
import { projectRepoFixture } from '@runlane/shared/fixtures/entities';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness();
});
afterEach(async () => {
  await h.close();
});

const HEAD = 'c'.repeat(40);
const finding = {
  severity: 'major' as const,
  file: 'src/a.ts',
  line: 3,
  title: 'Fehlende Prüfung',
  detail: 'x darf leer sein.',
};

async function reviewed(findings: object[] | undefined) {
  h.app.ctx.repos.projectRepos.create({
    ...projectRepoFixture,
    id: undefined as never,
    project_id: h.app.ctx.repos.projects.list()[0]!.id,
    provider: 'local',
    connection_id: null,
    local_path: '/srv/demo',
  });
  const host = h.host(['fake']);
  const card = await h.card({
    agent_config: { executor: 'fake', review_after_success: 'same' },
  });
  const { run } = await h.claim(host, card.id);
  await h.finish(host, run, {
    result: { summary: 'Umgesetzt.', revision: HEAD, tests: { command: 't', passed: true } },
  });
  const review = (await h.service.claim(host))!;
  if (findings)
    h.service.report(review.run.id, { summary: 'geprüft', findings: findings as never });
  await h.finish(host, review.run, { result: { summary: 'geprüft' } });
  return { card, review };
}

test('the review checks out the reviewed head and its findings reach the card', async () => {
  const { card, review } = await reviewed([finding]);
  expect(review.card.fields).toMatchObject({
    runlane_read_only: true,
    runlane_review: { head: HEAD },
  });
  expect(review.repo).not.toBeNull();
  expect(review.prompt).toContain('findings');
  expect(h.comments(card.id).join('\n')).toContain('major: Fehlende Prüfung (src/a.ts:3)');
  expect(h.events(card.id).find((e) => e.type === 'review_result')?.payload.findings).toEqual([
    finding,
  ]);
  // Rework on findings is off by default.
  expect(h.runsOf(card.id)).toHaveLength(1);
});

test('serious findings start exactly one rework when the project wants it', async () => {
  h.defaults({ review_rework: true });
  const { card } = await reviewed([finding]);
  expect(h.runsOf(card.id)).toHaveLength(2);
  expect(h.runsOf(card.id)[1]!.prompt).toContain('x darf leer sein.');

  // The rework is reviewed again, but its findings do not start another one.
  const host = h.app.ctx.repos.runners.list()[0]!;
  const rework = (await h.service.claim(host))!;
  await h.finish(host, rework.run, { result: { summary: 'ok', revision: 'd'.repeat(40) } });
  const second = (await h.service.claim(host))!;
  h.service.report(second.run.id, { summary: 'geprüft', findings: [finding] });
  await h.finish(host, second.run, { result: { summary: 'geprüft' } });
  expect(h.runsOf(card.id)).toHaveLength(2);
});

test('minor findings start nothing and a missing report is said', async () => {
  h.defaults({ review_rework: true });
  const { card } = await reviewed(undefined);
  expect(h.comments(card.id).join('\n')).toContain('ohne strukturierte Befunde');
  expect(h.runsOf(card.id)).toHaveLength(1);
});

test('the owner asks for a review by hand; it reports back and leaves nothing to do', async () => {
  const host = h.host(['fake']);
  const card = await h.card({ agent_config: { executor: 'fake' } });
  const url = `/api/cards/${card.id}/agent-review`;
  await h.api('POST', url, {}, 409);
  const { run } = await h.claim(host, card.id);
  await h.finish(host, run, { result: { summary: 'Umgesetzt.', revision: HEAD } });

  const { ref } = await h.api('POST', url, {}, 201);
  expect(h.comments(card.id).join('\n')).toContain(ref);
  // One at a time.
  await h.api('POST', url, {}, 409);
  const review = (await h.service.claim(host))!;
  h.service.report(review.run.id, { summary: 'geprüft', findings: [finding] });
  await h.finish(host, review.run, { result: { summary: 'geprüft' } });
  expect(h.comments(card.id).join('\n')).toContain('Fehlende Prüfung');
  // The reviewed card was not started again, and the review is done instead of waiting for a person.
  expect(h.runsOf(card.id)).toHaveLength(1);
  const { columns } = h.app.ctx.repos;
  const roleOf = (id: string) => columns.get(h.app.ctx.repos.cards.get(id)!.column_id)?.role;
  expect(roleOf(review.card.id)).toBe('done');
  expect(roleOf(card.id)).toBe('review');
  await h.api('POST', url, {}, 201);
});
