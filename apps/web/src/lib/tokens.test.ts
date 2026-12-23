import { expect, test } from 'vitest';
import { isGlobalWrite, tokenBadges, tokenBody } from './tokens.ts';

const now = new Date('2026-12-17T10:00:00.000Z');
const form = { name: 'ci', kind: 'read', project: '', days: 90, confirmed: false } as const;

test('a global write token carries the confirmation, others do not', () => {
  expect(tokenBody({ ...form, kind: 'write', days: 30, confirmed: true }, now)).toMatchObject({
    scopes: ['api:read', 'api:write'],
    confirm_global_write: true,
    expires_at: '2027-01-16T10:00:00.000Z',
  });
  expect(tokenBody({ ...form, kind: 'write', project: 'p1' }, now)).not.toHaveProperty(
    'confirm_global_write',
  );
  expect(tokenBody(form, now)).not.toHaveProperty('confirm_global_write');
  expect(isGlobalWrite('write', '')).toBe(true);
  expect(isGlobalWrite('runner', '')).toBe(false);
});

test('marks unlimited, global write, expiring and expired tokens', () => {
  const base = { project_id: null, scopes: ['api:read' as const] };
  expect(tokenBadges({ ...base, expires_at: null }, now).unlimited).toBe(true);
  expect(tokenBadges({ ...base, scopes: ['api:write'], expires_at: null }, now).globalWrite).toBe(
    true,
  );
  expect(
    tokenBadges({ project_id: 'p', scopes: ['api:write'], expires_at: null }, now).globalWrite,
  ).toBe(false);
  expect(tokenBadges({ ...base, expires_at: '2026-12-20T10:00:00.000Z' }, now).expiresInDays).toBe(
    3,
  );
  expect(tokenBadges({ ...base, expires_at: '2027-03-01T10:00:00.000Z' }, now).expiresInDays).toBe(
    null,
  );
  expect(tokenBadges({ ...base, expires_at: '2026-12-16T10:00:00.000Z' }, now).expired).toBe(true);
});
