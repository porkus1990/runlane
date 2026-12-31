/** A repository moved to another owner: stored addresses follow, and waiting cards go on. */
import { afterEach, beforeEach, expect, test } from 'vitest';
import { followMove } from '../git/moved.ts';
import { automationProject, sha, tests, upToPr } from '../testing/automation.ts';
import { createRunHarness, type RunHarness } from '../testing/runs.ts';

let h: RunHarness;
beforeEach(async () => {
  h = await createRunHarness({ RUNLANE_EMBEDDED_RUNNER: '0' });
}, 30_000);
afterEach(async () => {
  await h.close();
});

test('a moved repository keeps its orders and pull requests', async () => {
  const p = await automationProject(h, upToPr);
  const card = await h.card();
  const url = await p.open('runlane/a');
  await p.work({ pr_url: url, revision: sha, tests });
  await p.sweep();
  const before = p.intent(card.id);
  const repo = p.repos.projectRepos.listByProject(p.id)[0]!;
  const moved = { ...repo, owner: 'neu' };
  expect(followMove(p.ctx, repo, moved as never)).toBe(true);
  expect(p.repos.projectRepos.get(repo.id)!.owner).toBe('neu');
  expect(p.repos.cards.get(card.id)!.pr!.url).toContain(`/neu/${repo.name}/pull/`);
  await p.sweep();
  expect(p.intent(card.id).reason).toBe(before.reason);
  expect(followMove(p.ctx, p.repos.projectRepos.get(repo.id)!, moved as never)).toBe(false);
});

test('a card left open waits for its turn and does not look like the owner’s', async () => {
  const p = await automationProject(h, upToPr);
  const card = await h.card();
  await p.work({ completed: false, missing: 'Handtest' });
  await p.sweep();
  await p.save({ ...upToPr, max_children: 3, paused: true });
  const reply = await h.app.inject({
    method: 'GET',
    url: `/api/cards/${card.id}/automation`,
    cookies: h.cookies,
  });
  expect(reply.json().state).toMatchObject({ code: 'paused' });
});
