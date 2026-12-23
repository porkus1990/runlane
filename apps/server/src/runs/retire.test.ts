/** P2-6 rest: runners learn which of their cards are done. */
import { expect, test, vi } from 'vitest';
import { runnerHub } from '../runners/hub.ts';
import { createRunHarness } from '../testing/runs.ts';

test('cards that have been done for a day are named to their runner, hourly', async () => {
  const h = await createRunHarness();
  try {
    const host = h.host();
    const card = await h.card();
    const { run } = await h.claim(host, card.id);
    await h.finish(host, run, {});
    const hub = runnerHub(h.app.ctx);
    vi.spyOn(hub, 'isConnected').mockReturnValue(true);
    const retire = vi.spyOn(hub, 'retire');
    const done = h.columns.find((c) => c.role === 'done')!;
    h.app.ctx.repos.cards.update(card.id, { column_id: done.id });
    const day = 86_400_000;
    h.service.sweep(Date.now() + 2 * day);
    h.service.sweep(Date.now() + 2 * day + 1000);
    expect(retire).toHaveBeenCalledTimes(1);
    expect(retire.mock.calls[0]![1]).toEqual([{ slug: 'demo', number: card.number }]);
  } finally {
    await h.close();
  }
});
