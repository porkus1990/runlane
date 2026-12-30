/** P2-6 rest: runners learn which of their cards are done. */
import { expect, test, vi } from 'vitest';
import { runnerHub } from '../runners/hub.ts';
import { createRunHarness } from '../testing/runs.ts';

test('a done card is named to its runner within a minute, once, and again after an hour', async () => {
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
    const start = Date.now();
    h.service.sweep(start);
    expect(retire).toHaveBeenCalledTimes(1);
    expect(retire.mock.calls[0]![1]).toEqual([{ slug: 'demo', number: card.number }]);
    h.service.sweep(start + 61_000);
    expect(retire).toHaveBeenCalledTimes(1);
    h.service.sweep(start + 3_600_000);
    expect(retire).toHaveBeenCalledTimes(2);
  } finally {
    await h.close();
  }
});

test('an open card keeps its worktree until it is done, and again after it was reopened', async () => {
  const h = await createRunHarness();
  try {
    const host = h.host();
    const card = await h.card();
    const { run } = await h.claim(host, card.id);
    await h.finish(host, run, {});
    const hub = runnerHub(h.app.ctx);
    vi.spyOn(hub, 'isConnected').mockReturnValue(true);
    const retire = vi.spyOn(hub, 'retire');
    const column = (role: string) => h.columns.find((c) => c.role === role)!.id;
    const move = (role: string) =>
      h.app.ctx.repos.cards.update(card.id, { column_id: column(role) });
    const start = Date.now();
    move('review');
    h.service.sweep(start);
    expect(retire).not.toHaveBeenCalled();
    move('done');
    h.service.sweep(start + 61_000);
    expect(retire).toHaveBeenCalledTimes(1);
    move('review');
    h.service.sweep(start + 122_000);
    expect(retire).toHaveBeenCalledTimes(1);
    move('done');
    h.service.sweep(start + 183_000);
    expect(retire).toHaveBeenCalledTimes(2);
  } finally {
    await h.close();
  }
});
