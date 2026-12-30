import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { EXIT_REASONS, WORK_CODES } from '@runlane/shared/work-state';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const words = (language: string) =>
  JSON.parse(readFileSync(root + `apps/web/src/i18n/${language}/state.json`, 'utf8')) as Record<
    string,
    Record<string, string>
  >;

test.each(['de', 'en'])('section 2: every state code has a sentence (%s)', (language) => {
  expect(Object.keys(words(language).code!).sort()).toEqual([...WORK_CODES].sort());
});

/** Literal exit reasons written by the server and the runner. */
function producedReasons() {
  const found = new Set<string>();
  const patterns = [
    /exit_?[rR]eason:\s*'([a-z_.]+)'/g,
    /\.fail\((?:run|updated|queued), '([a-z_.]+)'/g,
    /\.end\(\w+, '(?:succeeded|failed|cancelled|timed_out)', '([a-z_.]+)'/g,
  ];
  for (const dir of ['apps/server/src', 'apps/runner/src', 'packages/runner-core/src'])
    for (const name of readdirSync(root + dir, { recursive: true, encoding: 'utf8' })) {
      if (!name.endsWith('.ts') || name.includes('.test.') || name.includes('testing')) continue;
      const source = readFileSync(`${root}${dir}/${name}`, 'utf8');
      for (const pattern of patterns)
        for (const match of source.matchAll(pattern)) found.add(match[1]!);
    }
  return [...found];
}

test('section 2: every exit reason the code can produce is known', () => {
  const found = producedReasons();
  expect(found.length).toBeGreaterThan(20);
  expect(found.filter((r) => !(EXIT_REASONS as readonly string[]).includes(r))).toEqual([]);
});
