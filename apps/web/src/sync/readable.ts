/**
 * The short form of a text the sync wrote for a card. Sources keep long evidence, references and raw fields; whoever
 * opens the card first needs what it is about and what to do. The text itself is never changed, only its display.
 */
export interface ReadableText {
  /** Next steps named by the source, in its order. */
  steps: string[];
  /** The beginning of the text: whole if it is short, otherwise cut at the end of a sentence or word. */
  lead: string;
}

const LEAD_MAX = 320;
const STEP_KEYS = new Set(['schritte', 'naechster_schritt', 'next', 'next_step', 'steps']);

/** Cuts at the last end of a sentence, or else at the last word. */
export function shorten(text: string, max = LEAD_MAX): string {
  const whole = text.trim();
  if (whole.length <= max) return whole;
  const part = whole.slice(0, max);
  // "27.12. zusammen" is no end of a sentence: a capital letter has to follow, and no digit may come before.
  const ends = [...part.matchAll(/[^\d\s][.!?](?=\s+\p{Lu})/gu)];
  const end = ends.at(-1);
  if (end && end.index >= max / 4) return part.slice(0, end.index + end[0].length);
  return part.slice(0, Math.max(part.search(/\s\S*$/), 1)).trimEnd() + ' …';
}

function stepsOf(value: string): string[] {
  if (value.startsWith('[')) {
    try {
      const list: unknown = JSON.parse(value);
      if (Array.isArray(list))
        return list.filter((s): s is string => typeof s === 'string' && !!s.trim());
    } catch {
      // Shortened by the import: better the raw text than nothing.
    }
  }
  return value.trim() ? [value.trim()] : [];
}

/** `null` if the text does not end with the list of raw fields the import writes: then it is shown as it is. */
export function readableText(text: string): ReadableText | null {
  const parts = text.replace(/\r\n/g, '\n').split(/^## .*$/m);
  if (parts.length < 2) return null;
  const fields = parts
    .at(-1)!
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => /^- ([^:]+): (.*)$/.exec(line));
  if (fields.length === 0 || fields.some((field) => !field)) return null;
  const steps = fields.flatMap((field) => (STEP_KEYS.has(field![1]!) ? stepsOf(field![2]!) : []));
  const lead = parts.slice(0, -1).find((part) => part.trim()) ?? '';
  return { steps: [...new Set(steps)], lead: shorten(lead) };
}
