import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { DIRECTORY, serviceStatus } from './status.ts';

const doc = readFileSync(new URL('../../../../docs/alpha-status.md', import.meta.url), 'utf8');

test('only a service proven with a real account is called verified', () => {
  expect(DIRECTORY.filter((id) => serviceStatus(id) === 'verified')).toEqual(['github']);
});

test('the capability table of the documentation says the same for every service', () => {
  const rows = new Map(
    [
      ...doc.matchAll(
        /^\| `([a-z0-9-]+)` \| (Geprüft|Experimentell) \/ (Verified|Experimental) \|/gm,
      ),
    ].map((match) => [match[1]!, match[2] === 'Geprüft' ? 'verified' : 'experimental']),
  );
  expect([...rows.keys()].sort()).toEqual([...DIRECTORY].sort());
  for (const id of DIRECTORY) expect(rows.get(id), id).toBe(serviceStatus(id));
});
