import { describe, expect, it } from 'vitest';
import { isFieldWritable, syncMappingSchema } from './sync.ts';

describe('sync mapping schema', () => {
  it('fills defaults: nothing writable, trigger columns forbidden', () => {
    const mapping = syncMappingSchema.parse({});
    expect(mapping).toMatchObject({
      writable: [],
      protected: [],
      allow_trigger_columns: false,
      statuses: [],
    });
  });

  it('accepts roles, column ids and card or custom field targets', () => {
    const mapping = syncMappingSchema.parse({
      status_field: 'column',
      statuses: [
        { external: 'open', target: { role: 'todo' } },
        { external: 'wip', target: { column_id: '01J00000000000000000000000' } },
      ],
      fields: [
        { external: 'title', target: { field: 'title' } },
        { external: 'wer', target: { custom: 'owner' } },
      ],
    });
    expect(mapping.statuses).toHaveLength(2);
  });

  it('rejects unknown keys, unknown roles and too many entries', () => {
    expect(syncMappingSchema.safeParse({ extra: 1 }).success).toBe(false);
    expect(
      syncMappingSchema.safeParse({ statuses: [{ external: 'a', target: { role: 'nope' } }] })
        .success,
    ).toBe(false);
    expect(
      syncMappingSchema.safeParse({ writable: Array.from({ length: 101 }, (_, i) => `f${i}`) })
        .success,
    ).toBe(false);
  });

  it('lets protected fields win over the writable allowlist', () => {
    const mapping = syncMappingSchema.parse({ writable: ['title', 'wer'], protected: ['wer'] });
    expect(isFieldWritable(mapping, 'title')).toBe(true);
    expect(isFieldWritable(mapping, 'wer')).toBe(false);
    expect(isFieldWritable(mapping, 'other')).toBe(false);
  });
});
