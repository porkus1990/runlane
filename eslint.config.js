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
  prettier,
);
