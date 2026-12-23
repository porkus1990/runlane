import { expect, test } from 'vitest';
import i18next from '../i18n/index.ts';
import { actorName } from '../components/card/actor.ts';
import { DELETED_USER, displayUser, isDeletedUser } from './deleted-user.ts';

for (const [language, label] of [
  ['de', 'Gelöschter Nutzer'],
  ['en', 'Deleted user'],
] as const) {
  test(`the placeholder reads "${label}" in ${language}, never the raw id`, async () => {
    await i18next.changeLanguage(language);
    const t = i18next.t.bind(i18next);
    expect(displayUser(t, DELETED_USER)).toBe(label);
    expect(actorName(t, DELETED_USER)).toBe(label);
    expect(actorName(t, DELETED_USER)).not.toContain('deleted');
    expect(displayUser(t, 'agent:default')).toBe('agent:default');
  });
}

test('only the exact placeholder counts as deleted', () => {
  expect(isDeletedUser('user:deleted')).toBe(true);
  expect(isDeletedUser('user:deleted2')).toBe(false);
  expect(isDeletedUser('user:abc')).toBe(false);
  expect(isDeletedUser(null)).toBe(false);
});
