/** The cards under "## Erste Karten" of an approved plan; code blocks are skipped. */
const MAX_CARDS = 30;

export function planCards(plan: string): { title: string; body: string }[] {
  const cards: { title: string; body: string }[] = [];
  let fenced = false;
  let wanted = false;
  for (const line of plan.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    else if (fenced) continue;
    else if (/^#{1,6}\s/.test(line)) wanted = /erste karten/i.test(line);
    else if (wanted) {
      const item = /^(?:[-*]|\d+\.)\s+(.+)$/.exec(line)?.[1];
      if (!item) continue;
      const [head = '', ...rest] = item.replaceAll('**', '').split(': ');
      const title = head.trim().slice(0, 300);
      if (title) cards.push({ title, body: rest.join(': ').trim() });
      if (cards.length === MAX_CARDS) break;
    }
  }
  return cards;
}
