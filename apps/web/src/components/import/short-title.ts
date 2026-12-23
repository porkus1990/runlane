/** Longer titles get a shorter suggestion on import; a card shows about two lines of this length. */
export const LONG_TITLE = 90;

/** Cut at a word, preferably at the end of the first sentence. */
export function shortTitle(title: string): string {
  const text = title.trim();
  if (text.length <= LONG_TITLE) return text;
  const sentence = /^.{20,}?[.!?:](?=\s)/.exec(text)?.[0];
  if (sentence && sentence.length <= LONG_TITLE) return sentence.replace(/[.:]$/, '');
  const cut = text.slice(0, LONG_TITLE - 1);
  const space = cut.lastIndexOf(' ');
  return (space > LONG_TITLE / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, '') + '…';
}
