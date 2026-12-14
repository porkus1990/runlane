import { expect, test } from 'vitest';
import type { PluginView } from '../plugins/types.ts';
import {
  compact,
  fromKindValue,
  fromLocalInput,
  pluginKinds,
  toKindValue,
  toList,
  toLocalInput,
} from './values.ts';

test('list, date and empty values', () => {
  expect(toList(' web, api ,web,, ')).toEqual(['web', 'api']);
  expect(fromLocalInput(toLocalInput('2026-12-24T17:30:00.000Z'))).toBe('2026-12-24T17:30:00.000Z');
  expect(fromLocalInput('')).toBeNull();
  expect(compact({ a: '', b: [], c: undefined, d: 0 })).toEqual({ d: 0 });
});

test('plugin card kinds come from enabled, intact plugins only', () => {
  const plugin = (id: string, label: string, rest: Partial<PluginView> = {}) =>
    ({
      enabled: true,
      problem: null,
      description: { card_kinds: [{ id, label }] },
      ...rest,
    }) as PluginView;
  expect(
    pluginKinds([
      plugin('email', 'E-Mail'),
      plugin('email', 'Zweite'),
      plugin('off', 'Aus', { enabled: false }),
      plugin('bad', 'Kaputt', { problem: { code: 'changed', message: '' } }),
    ]),
  ).toEqual([{ id: 'email', label: 'E-Mail' }]);
});

test('kind and plugin kind share one select value', () => {
  expect(toKindValue({ kind: 'custom', custom_kind: 'email' })).toBe('custom:email');
  expect(toKindValue({ kind: 'custom', custom_kind: null })).toBe('custom');
  expect(fromKindValue('custom:email')).toEqual({ kind: 'custom', custom_kind: 'email' });
  expect(fromKindValue('code')).toEqual({ kind: 'code', custom_kind: null });
});
