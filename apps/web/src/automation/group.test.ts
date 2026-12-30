import { expect, test } from 'vitest';
import type { WorkCard } from '@runlane/shared/workspace';
import { groupCauses } from './group.ts';
const entry = (n: number, key?: string) => ({
  c: { id: String(n), queueReason: 'offline', causeKey: key } as WorkCard,
});
test('only visible entries with a verified common cause share one decision', () => {
  const all = Array.from({ length: 20 }, (_, i) => entry(i, 'runner A'));
  expect(groupCauses(all, (r) => r.c)).toHaveLength(1);
  const visible = [...all.slice(0, 5), entry(21, 'runner B'), entry(22), entry(23)];
  const grouped = groupCauses(visible, (r) => r.c);
  expect(grouped.map((g) => g.items.length)).toEqual([5, 1, 1, 1]);
  expect(grouped[0]?.items.map((r) => r.c.id)).toEqual(['0', '1', '2', '3', '4']);
});
