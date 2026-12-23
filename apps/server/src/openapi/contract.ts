/**
 * Contract check (HA-1): what the baseline promises must still be in the current document.
 * Additions are fine. A removed path, method, status code, property or a changed `type` is a break.
 * Arrays (`anyOf`, `enum`, `required`, ...) are not compared; descriptive keys are ignored.
 */
const IGNORED = new Set(['description', 'summary', 'default', 'pattern', 'format', 'examples']);

export function breakingChanges(baseline: unknown, current: unknown, at = '#'): string[] {
  if (Array.isArray(baseline) || Array.isArray(current)) return [];
  if (typeof baseline !== 'object' || baseline === null) return [];
  if (typeof current !== 'object' || current === null) return [`${at}: removed`];
  const base = baseline as Record<string, unknown>;
  const cur = current as Record<string, unknown>;
  const out: string[] = [];
  for (const [key, value] of Object.entries(base)) {
    const plain = typeof value !== 'object' || value === null || Array.isArray(value);
    if ((IGNORED.has(key) && plain) || key.startsWith('x-')) continue;
    if (!(key in cur)) {
      out.push(`${at}/${key}: removed`);
      continue;
    }
    if (key === 'type' && plain) {
      if (JSON.stringify(value) !== JSON.stringify(cur[key]))
        out.push(`${at}/type: ${JSON.stringify(value)} -> ${JSON.stringify(cur[key])}`);
      continue;
    }
    out.push(...breakingChanges(value, cur[key], `${at}/${key}`));
  }
  return out;
}
