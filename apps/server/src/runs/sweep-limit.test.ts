/** Very many lost runs must not block the server in one tick. */
import { expect, test } from 'vitest';
import { createRunHarness } from '../testing/runs.ts';

test('one sweep gives up at most 200 runs, the next tick takes the rest', async () => {
  const h = await createRunHarness();
  try {
    const cards = [];
    for (let i = 0; i < 203; i++) cards.push(await h.card());
    for (const card of cards) {
      const run = h.service.enqueue(card.id, { actor: 'system' });
      // Active without a job: nobody has it any more.
      h.app.ctx.repos.runs.update(run.id, { status: 'running' });
      h.app.ctx.repos.jobs.delete(h.app.ctx.repos.jobs.findByRun(run.id)!.id);
    }
    const running = () => h.app.ctx.repos.runs.listByStatus(['running']).length;
    h.service.sweep();
    expect(running()).toBe(3);
    h.service.sweep();
    expect(running()).toBe(0);
  } finally {
    await h.close();
  }
}, 60_000);
