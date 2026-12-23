import { afterEach, expect, test, vi } from 'vitest';
import { aliasEnv, attachEnvLogger, readEnv, resetEnvAliasState } from './env-alias.ts';

afterEach(resetEnvAliasState);

function logger() {
  return { warn: vi.fn<(message: string) => void>() };
}

test('the new name wins over the old one', () => {
  expect(readEnv({ RUNLANE_PORT: '1', WERKBANK_PORT: '2' }, 'PORT')).toBe('1');
  expect(readEnv({ WERKBANK_PORT: '2' }, 'PORT')).toBe('2');
  expect(readEnv({ RUNLANE_PORT: '1' }, 'PORT')).toBe('1');
  expect(readEnv({}, 'PORT')).toBeUndefined();
});

test('an empty new value falls back to the old one (Compose passes unset values as empty)', () => {
  expect(readEnv({ RUNLANE_PORT: '', WERKBANK_PORT: '2' }, 'PORT')).toBe('2');
  expect(readEnv({ RUNLANE_PORT: '', WERKBANK_PORT: '' }, 'PORT')).toBeUndefined();
});

test('each old name is reported exactly once, new names never', () => {
  const log = logger();
  attachEnvLogger(log);
  readEnv({ WERKBANK_PORT: '2' }, 'PORT');
  readEnv({ WERKBANK_PORT: '2' }, 'PORT');
  readEnv({ WERKBANK_PORT: '2', RUNLANE_PORT: '1' }, 'PORT');
  readEnv({ RUNLANE_HOST: 'x' }, 'HOST');
  readEnv({ WERKBANK_HOST: 'y' }, 'HOST');
  expect(log.warn).toHaveBeenCalledTimes(2);
  expect(log.warn.mock.calls[0]![0]).toContain('WERKBANK_PORT');
  expect(log.warn.mock.calls[0]![0]).toContain('RUNLANE_PORT');
  expect(log.warn.mock.calls[1]![0]).toContain('WERKBANK_HOST');
});

test('warnings before a logger exists are buffered and flushed once', () => {
  readEnv({ WERKBANK_PORT: '2' }, 'PORT');
  readEnv({ WERKBANK_PORT: '2' }, 'PORT');
  const log = logger();
  attachEnvLogger(log);
  expect(log.warn).toHaveBeenCalledTimes(1);
  attachEnvLogger(log);
  expect(log.warn).toHaveBeenCalledTimes(1);
});

test('warnings never contain the value', () => {
  const log = logger();
  attachEnvLogger(log);
  readEnv({ WERKBANK_MASTER_KEY: 'super-secret-value' }, 'MASTER_KEY');
  expect(log.warn.mock.calls[0]![0]).not.toContain('super-secret-value');
});

test('aliasEnv returns the new names', () => {
  expect(aliasEnv({ WERKBANK_PORT: '2', RUNLANE_HOST: 'h' }, ['PORT', 'HOST', 'DATA'])).toEqual({
    RUNLANE_PORT: '2',
    RUNLANE_HOST: 'h',
    RUNLANE_DATA: undefined,
  });
});
