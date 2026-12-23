import { describe, expect, it } from 'vitest';
import { runConnectorContract } from './conformance.ts';
import { SyncError, classifyHttpStatus, parseRetryAfterMs, scrubSecrets } from './errors.ts';
import {
  FAKE_WEBHOOK_SAMPLES,
  createFakeConnector,
  fakeConnectorFactory,
} from './fake-connector.ts';
import { createFakeSystem } from './fake-system.ts';
import { capabilityMismatches } from './connector.ts';
import { changeResultSchema, connectorDescriptionSchema, externalItemSchema } from './schemas.ts';
import { SYNC_LIMITS } from './limits.ts';

describe('fake connector', () => {
  runConnectorContract(
    (config) => {
      const system = createFakeSystem();
      return { connector: createFakeConnector(system, config), system };
    },
    { config: { pageSize: 40 }, webhook: FAKE_WEBHOOK_SAMPLES },
  );
});

describe('sync-sdk helpers', () => {
  it('scrubs credential values, also nested, and shortens long text', () => {
    const text = scrubSecrets('a abcd1234 b zzzz9999 c', {
      token: 'abcd1234',
      nested: { k: 'zzzz9999' },
    });
    expect(text).toBe('a [redacted] b [redacted] c');
    expect(scrubSecrets('x'.repeat(2000), {}).length).toBeLessThan(600);
  });

  it('classifies HTTP statuses', () => {
    expect(classifyHttpStatus(401)).toBe('unauthorized');
    expect(classifyHttpStatus(404)).toBe('not_found');
    expect(classifyHttpStatus(429)).toBe('rate_limited');
    expect(classifyHttpStatus(503)).toBe('transient');
    expect(classifyHttpStatus(422)).toBe('permanent');
    expect(parseRetryAfterMs('2')).toBe(2000);
    expect(parseRetryAfterMs('nope')).toBe(0);
    expect(parseRetryAfterMs(null)).toBe(0);
  });

  it('marks only rate_limited and transient errors as retryable', () => {
    expect(new SyncError('rate_limited', 'x', { retryAfterMs: 5 }).retryable).toBe(true);
    expect(new SyncError('transient', 'x').retryable).toBe(true);
    expect(new SyncError('permanent', 'x').retryable).toBe(false);
    expect(new SyncError('unauthorized', 'x').retryAfterMs).toBeUndefined();
  });

  it('exports a JSON schema of the configuration', () => {
    const d = createFakeConnector(createFakeSystem()).describe();
    expect(connectorDescriptionSchema.parse(d).configJsonSchema).toHaveProperty(
      'properties.pageSize',
    );
    expect(capabilityMismatches(createFakeConnector(createFakeSystem()))).toEqual([]);
    expect(fakeConnectorFactory(createFakeSystem()).create({}).describe().name).toBe('fake');
  });

  it('rejects unknown fields and oversized values in the schemas', () => {
    const base = {
      externalId: 'a',
      version: '1',
      updatedAt: '2026-01-01T00:00:00.000Z',
      fields: {},
    };
    expect(externalItemSchema.safeParse(base).success).toBe(true);
    expect(externalItemSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(
      externalItemSchema.safeParse({
        ...base,
        fields: { t: 'x'.repeat(SYNC_LIMITS.maxFieldBytes + 1) },
      }).success,
    ).toBe(false);
    expect(
      changeResultSchema.safeParse({ status: 'rejected', idempotencyKey: 'k', code: 'bogus' })
        .success,
    ).toBe(false);
  });

  it('refuses an invalid fake configuration', () => {
    expect(() => createFakeConnector(createFakeSystem(), { pageSize: 0 })).toThrow(SyncError);
  });
});
