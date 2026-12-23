import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['{apps,packages,plugins}/*/src/**/*.test.{ts,tsx}', 'scripts/*.vitest.mjs'],
    // Only used by `pnpm test:coverage`; the plain `vitest run` stays unchanged.
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'lcov', 'json-summary'],
      reportsDirectory: './coverage',
      include: ['{apps,packages,plugins}/*/src/**/*.{ts,tsx}'],
      exclude: [
        '**/*.test.{ts,tsx}',
        '**/*.spec.{ts,tsx}',
        '**/*.d.ts',
        '**/testing/**',
        '**/__fixtures__/**',
        '**/fixtures/**',
        '**/generated/**',
        '**/*.generated.*',
      ],
      // Baseline measured on 2026-12-17 minus 1 percentage point (rounded down).
      // These minimums are only ever raised, never lowered.
      thresholds: { lines: 72, statements: 70, functions: 58, branches: 59 },
    },
  },
});
