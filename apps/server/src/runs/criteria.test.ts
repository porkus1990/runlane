/** P4-6: answers to acceptance criteria and suggestions for them. */
import { acceptanceCriteria, buildPrompt } from '@runlane/prompts';
import { cardFixture, projectFixture } from '@runlane/shared/fixtures/entities';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness();
});
afterEach(async () => {
  await h.close();
});

test('the prompt numbers the criteria and asks for an answer to each', () => {
  expect(acceptanceCriteria('Fertig wenn:\n- [ ] A\n- B')).toEqual(['A', 'B']);
  expect(acceptanceCriteria('Es startet.')).toEqual(['Es startet.']);
  const prompt = buildPrompt({
    ref: 'DEMO-1',
    card: { ...cardFixture, acceptance: '- A\n- B' },
    project: projectFixture,
    repo: null,
    comments: [],
  });
  expect(prompt).toContain('`criteria`');
  expect(prompt).toContain('1. A\n2. B');
});

test('open and unanswered criteria are said clearly and never ticked', async () => {
  const host = h.host();
  const acceptance = '- [ ] A\n- [ ] B\n- [ ] C';
  const card = await h.card({ acceptance });
  const { run } = await h.claim(host, card.id);
  h.service.report(run.id, {
    summary: 'ok',
    criteria: [
      { index: 1, status: 'met', evidence: 'Test' },
      { text: 'b', status: 'not_met' },
    ],
  });
  await h.finish(host, run, { result: { summary: 'ok' } });
  const event = h.events(card.id).find((e) => e.type === 'criteria_result')!;
  expect((event.payload.criteria as { status: string }[]).map((c) => c.status)).toEqual([
    'met',
    'not_met',
    'unclear',
  ]);
  expect(h.comments(card.id).join('\n')).toContain('2 von 3');
  expect((await h.api('GET', `/api/cards/${card.id}`)).card.acceptance).toBe(acceptance);
});

test('a suggestion is shown at the card and saved nowhere else', async () => {
  const host = h.host();
  const card = await h.card({ agent_config: { executor: 'fake' } });
  // The web app names the card by its reference, not by its id.
  const { ref } = (await h.api('GET', `/api/cards/${card.id}`)).card;
  const url = `/api/cards/${ref}/criteria/suggest`;
  const created = await h.api('POST', url, {}, 201);
  await h.api('POST', url, {}, 409);
  const assigned = (await h.service.claim(host))!;
  expect(assigned.run.id).toBe(created.run_id);
  expect(assigned.card.fields).toMatchObject({ runlane_report_only: true });
  expect(assigned.mcp_config).toMatchObject({ runlane_restrict: 'no_shell' });
  h.service.report(assigned.run.id, { summary: 'ok', suggested_criteria: ['Login geht'] });
  await h.finish(host, assigned.run, { result: { summary: 'ok' } });
  const event = h.events(card.id).find((e) => e.type === 'criteria_suggested');
  expect(event?.payload.criteria).toEqual(['Login geht']);
  expect((await h.api('GET', `/api/cards/${card.id}`)).card.acceptance).toBe(card.acceptance);
});
