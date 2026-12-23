import { describe, expect, it } from 'vitest';
import { parseLoadSpec } from './sync-load-fake.ts';

describe('load test fake sync connectors', () => {
  it('reads sources:boards:items and ignores everything else', () => {
    expect(parseLoadSpec('3:5:1000')).toEqual([3, 5, 1000]);
    expect(parseLoadSpec(undefined)).toBeNull();
    expect(parseLoadSpec('')).toBeNull();
    expect(parseLoadSpec('3:5')).toBeNull();
    expect(parseLoadSpec('0:5:10')).toBeNull();
    expect(parseLoadSpec('a:b:c')).toBeNull();
  });
});
