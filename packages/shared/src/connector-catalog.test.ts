import { existsSync } from 'node:fs';
import { test, expect } from 'vitest';
import { BOUNDED_SOURCES, CONNECTOR_CATALOG } from './connector-catalog.ts';

test('each connector has its own acceptance, local checks exist, reads cannot grant writes', () => {
  const pairs = CONNECTOR_CATALOG.filter((c) => c.build.startsWith('K'));
  expect(pairs).toHaveLength(38);
  for (const [index, c] of pairs.entries()) {
    const id = String(index + 1).padStart(2, '0');
    expect([c.build, c.proof]).toEqual(['K' + id, 'V' + id]);
    if (!c.connection) expect(c.access).toEqual(['none']);
    if (c.localTest)
      expect(existsSync(new URL('../../../' + c.localTest, import.meta.url)), c.localTest).toBe(
        true,
      );
  }
  for (const source of BOUNDED_SOURCES) {
    const item = pairs.find((c) => c.connection === source);
    const access =
      source === 'stripe'
        ? ['payment', 'event']
        : source === 'azure_devops'
          ? ['read', 'comment']
          : ['read'];
    expect(item?.access, source).toEqual(access);
  }
  expect(CONNECTOR_CATALOG.some((c) => c.build === 'E03' && c.proof === 'E09')).toBe(true);
});
