import { beforeEach, expect, test, vi } from 'vitest';
import {
  arrivedIn,
  clearUnsent,
  readUnsent,
  removeUnsent,
  UNSENT_MAX_AGE_MS,
  writeUnsent,
} from './unsent-comment.ts';

beforeEach(() => {
  const store: Record<string, string> = {};
  // Keys are own properties, as in the browser, where clearing lists them.
  Object.defineProperties(store, {
    getItem: { value: (key: string) => store[key] ?? null },
    setItem: { value: (key: string, value: string) => void (store[key] = value) },
    removeItem: { value: (key: string) => void delete store[key] },
  });
  vi.stubGlobal('localStorage', store);
});

const unsent = { body: 'Hallo', known: ['c1'], at: 1000 };

test('an unsent comment belongs to one account and expires after seven days', () => {
  writeUnsent('anna', 'card', unsent);
  expect(readUnsent('ben', 'card', 1000)).toBeNull();
  expect(readUnsent('anna', 'card', 1000 + UNSENT_MAX_AGE_MS)).toEqual(unsent);
  expect(readUnsent('anna', 'card', 1001 + UNSENT_MAX_AGE_MS)).toBeNull();
  expect(readUnsent('anna', 'card', 1000)).toBeNull();
});

test('only the confirmed text is removed; clearing takes the old ones or all', () => {
  writeUnsent('anna', 'card', { ...unsent, at: Date.now() });
  removeUnsent('anna', 'card', 'Anderes');
  expect(readUnsent('anna', 'card')).not.toBeNull();
  writeUnsent('anna', 'card', unsent);
  writeUnsent('anna', 'new', { ...unsent, at: Date.now() });
  clearUnsent(UNSENT_MAX_AGE_MS);
  expect(readUnsent('anna', 'card', 1000)).toBeNull();
  expect(readUnsent('anna', 'new')).not.toBeNull();
  clearUnsent();
  expect(readUnsent('anna', 'new')).toBeNull();
});

test('a comment counts as arrived only if it is new and of this account', () => {
  const comment = (id: string, author: string, body = 'Hallo') => ({ id, author, body });
  expect(arrivedIn([comment('c1', 'user:anna')], unsent, 'anna')).toBeUndefined();
  expect(arrivedIn([comment('c2', 'user:ben')], unsent, 'anna')).toBeUndefined();
  expect(arrivedIn([comment('c2', 'user:anna', 'Anderes')], unsent, 'anna')).toBeUndefined();
  expect(arrivedIn([comment('c2', 'user:anna')], unsent, 'anna')?.id).toBe('c2');
});
