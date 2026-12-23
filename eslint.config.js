import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['**/node_modules', '**/dist', 'data', 'test-results', 'playwright-report', '.claude'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // Plugin UI scripts run in the browser.
    files: ['apps/web/src/**/*.{ts,tsx}', 'plugins/*/ui.js'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    // Server and packages log through the structured logger (HO-3); no `console.*`.
    files: ['apps/server/src/**/*.ts', 'packages/*/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', '**/testing/**'],
    rules: { 'no-console': 'error' },
  },
  {
    // Command line entry points talk to a terminal and run without a logger. The server's own
    // CLI parts print through `apps/server/src/cli-output.ts`, which does not use `console`.
    files: ['packages/db/src/seed-cli.ts', 'packages/plugin-sdk/src/cli.ts'],
    rules: { 'no-console': 'off' },
  },
  prettier,
);
