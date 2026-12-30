import type { WorkCard } from '@runlane/shared/workspace';

/** Never infer a common runner from a reason alone. Only the server knows which runner is missing. */
export function groupCauses<T>(rows: T[], card: (row: T) => WorkCard) {
  const groups = new Map<string, { first: T; items: T[] }>();
  for (const row of rows) {
    const { id, causeKey } = card(row);
    const key = causeKey ? 'cause:' + causeKey : 'card:' + id;
    const seen = groups.get(key);
    if (seen) seen.items.push(row);
    else groups.set(key, { first: row, items: [row] });
  }
  return [...groups.values()];
}
