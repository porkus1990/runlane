import { expect, test } from 'vitest';
import { compareVersions, readFeed, selectRelease } from './feed.ts';

test('version order and channel selection', () => {
  expect(compareVersions('0.1.0-alpha.9', '0.1.0-alpha.10')).toBe(-1);
  expect(compareVersions('0.1.0-alpha.10', '0.1.0')).toBe(-1);
  expect(compareVersions('0.10.0', '0.9.9')).toBe(1);
  expect(compareVersions('junk', '0.1.0')).toBeNull();
  const feed = {
    schema: 1,
    releases: [{ version: '0.9.0' }, { version: '1.0.0-alpha.1', notes: 'http://example.org' }],
  };
  expect(selectRelease(feed, 'stable')).toEqual({ version: '0.9.0', notes: null });
  expect(selectRelease(feed, 'alpha')).toEqual({ version: '1.0.0-alpha.1', notes: null });
});

test('rejects oversized feeds and configures bounded fetch without redirects', async () => {
  await expect(
    readFeed(async (_url, init) => {
      expect(init?.redirect).toBe('error');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return new Response(' '.repeat(65537));
    }, 'https://updates.example.org/feed'),
  ).rejects.toThrow('size limit');
});
