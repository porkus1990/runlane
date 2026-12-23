import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test, vi } from 'vitest';
import { loadConfig } from './config.ts';
import { attachEnvLogger, resetEnvAliasState } from './env.ts';

afterEach(resetEnvAliasState);

test('configuration: new name wins, old name still works', () => {
  expect(loadConfig({ WERKBANK_PORT: '5000' }).port).toBe(5000);
  expect(loadConfig({ RUNLANE_PORT: '5001' }).port).toBe(5001);
  expect(loadConfig({ RUNLANE_PORT: '5001', WERKBANK_PORT: '5000' }).port).toBe(5001);
});

test('configuration: validation is unchanged for both spellings', () => {
  expect(() => loadConfig({ WERKBANK_PORT: 'x' })).toThrow(/RUNLANE_PORT/);
  expect(() => loadConfig({ RUNLANE_PORT: 'x' })).toThrow(/RUNLANE_PORT/);
  expect(() => loadConfig({ RUNLANE_EMBEDDED_RUNNER: 'yes' })).toThrow();
  expect(() => loadConfig({ WERKBANK_EMBEDDED_RUNNER: 'yes' })).toThrow();
  expect(() => loadConfig({ WERKBANK_TRUST_PROXY: 'true' })).toThrow();
  expect(() => loadConfig({ RUNLANE_METRICS_TOKEN: 'short' })).toThrow();
  expect(loadConfig({ RUNLANE_EMBEDDED_RUNNER: '1' }).embeddedRunner).toBe(true);
});

test('configuration: an old name is reported once per name', () => {
  const warn = vi.fn<(message: string) => void>();
  attachEnvLogger({ warn });
  loadConfig({ WERKBANK_PORT: '5000', WERKBANK_HOST: 'localhost' });
  loadConfig({ WERKBANK_PORT: '5000' });
  loadConfig({ RUNLANE_PORT: '5000' });
  expect(warn).toHaveBeenCalledTimes(2);
});

test('the server reads RUNLANE_/WERKBANK_ configuration only through env.ts', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name) && !path.includes('/testing/')) {
        const text = readFileSync(path, 'utf8');
        if (/process\.env(\.|\[['"])(WERKBANK|RUNLANE)_/.test(text)) offenders.push(path);
      }
    }
  };
  walk(join(root, 'src'));
  expect(offenders).toEqual([]);
});
