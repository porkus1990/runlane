/** The ESLint rule `no-console` is active for server and package sources, and not for tests (HO-3). */
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { expect, test, vi } from 'vitest';

// ESLint walks the whole server tree here; under parallel load this takes far longer than 5 s.
vi.setConfig({ testTimeout: 120_000 });

const root = fileURLToPath(new URL('../../../', import.meta.url));
const eslint = new ESLint({ cwd: root });

async function messages(filePath: string) {
  const [result] = await eslint.lintText('console.log("x");\n', { filePath: root + filePath });
  return result!.messages.filter((m) => m.ruleId === 'no-console');
}

test.each(['apps/server/src/example.ts', 'packages/shared/src/example.ts'])(
  'console in %s is an error',
  async (file) => {
    const found = await messages(file);
    expect(found).toHaveLength(1);
    expect(found[0]!.severity).toBe(2);
  },
);

test.each([
  'apps/server/src/example.test.ts',
  'packages/db/src/seed-cli.ts',
  'packages/plugin-sdk/src/cli.ts',
])('console in %s is allowed', async (file) => {
  expect(await messages(file)).toEqual([]);
});

test('the server sources contain no console call', async () => {
  const results = await eslint.lintFiles(['apps/server/src/**/*.ts']);
  expect(results.flatMap((r) => r.messages.filter((m) => m.ruleId === 'no-console')).length).toBe(
    0,
  );
});
