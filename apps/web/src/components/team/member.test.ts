import { expect, test } from 'vitest';
import { exportFileName, memberStatus, removalConfirmed } from './member.ts';

test('removing needs the exact email, anonymising does not', () => {
  expect(removalConfirmed('remove', '', 'a@example.org')).toBe(false);
  expect(removalConfirmed('remove', 'b@example.org', 'a@example.org')).toBe(false);
  expect(removalConfirmed('remove', ' A@Example.org ', 'a@example.org')).toBe(true);
  expect(removalConfirmed('anonymize', '', 'a@example.org')).toBe(true);
});

test('the export file name carries only the id, no email or name', () => {
  expect(exportFileName('01HABC')).toBe('runlane-export-01HABC.json');
  expect(exportFileName('../a@b.c')).toBe('runlane-export-abc.json');
});

test('status badges cover disabled, forced password change and deleted', () => {
  expect(memberStatus({ disabled: false })).toEqual([]);
  expect(memberStatus({ disabled: true })).toEqual(['disabled']);
  expect(memberStatus({ disabled: true, must_change_password: true })).toEqual([
    'disabled',
    'mustChange',
  ]);
  expect(memberStatus({ disabled: false, deleted: true })).toEqual(['deleted']);
});
