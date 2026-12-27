/** Which parts of two texts differ, word by word, to point at the changed spots of long values (pure). */
export interface Segment {
  text: string;
  changed: boolean;
}

/** Above this many cells the middle part is marked as a whole instead of compared word by word. */
const MAX_CELLS = 2_000_000;

const tokens = (text: string) => text.split(/(\s+)/).filter((part) => part !== '');

export function diffSegments(
  before: string,
  after: string,
): { before: Segment[]; after: Segment[] } {
  const a = tokens(before);
  const b = tokens(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  const keptA = a.map((_, i) => i < start || i >= a.length - end);
  const keptB = b.map((_, i) => i < start || i >= b.length - end);
  const rows = a.length - start - end;
  const cols = b.length - start - end;
  if (rows * cols <= MAX_CELLS) {
    // Longest common subsequence of the middle part, filled from the end.
    const width = cols + 1;
    const table = new Uint32Array((rows + 1) * width);
    for (let i = rows - 1; i >= 0; i--) {
      for (let j = cols - 1; j >= 0; j--) {
        table[i * width + j] =
          a[start + i] === b[start + j]
            ? table[(i + 1) * width + j + 1]! + 1
            : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
      }
    }
    for (let i = 0, j = 0; i < rows && j < cols;) {
      if (a[start + i] === b[start + j]) {
        keptA[start + i++] = true;
        keptB[start + j++] = true;
      } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) i++;
      else j++;
    }
  }
  return { before: merge(a, keptA), after: merge(b, keptB) };
}

/** Joins neighbours of the same kind; blank space never counts as a change on its own. */
function merge(parts: string[], kept: boolean[]): Segment[] {
  const out: Segment[] = [];
  parts.forEach((text, i) => {
    const changed = !kept[i] && text.trim() !== '';
    const last = out.at(-1);
    if (last && last.changed === changed) last.text += text;
    else out.push({ text, changed });
  });
  return out;
}

/** Only long or multi-line values get marks; short ones are read at a glance. */
export function isLong(value: string | null): boolean {
  return value !== null && (value.length > 80 || value.includes('\n'));
}
