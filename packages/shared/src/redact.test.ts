import { describe, expect, it, test } from 'vitest';
import { createRedactor } from './redact.ts';

// Assembled at runtime so that secret scanners do not flag the source.
const fake = (prefix: string) => prefix + 'x'.repeat(36);

test('replaces token patterns, URL passwords and registered secrets', () => {
  const redactor = createRedactor();
  redactor.addSecret('my"very-own-secret');
  for (const prefix of ['ghp_', 'github_pat_', 'sk-ant-', 'wb_', 'wbw_', 'rl_', 'rlw_']) {
    expect(redactor.redact(`key ${fake(prefix)} end`)).toBe('key [redacted] end');
  }
  expect(redactor.redact('https://x-access-token:abc123@github.com/a/b.git')).toBe(
    'https://x-access-token:[redacted]@github.com/a/b.git',
  );
  expect(redactor.redact(JSON.stringify({ v: 'my"very-own-secret' }))).toBe('{"v":"[redacted]"}');
  expect(redactor.redactDeep({ a: [`Bearer ${fake('')}`], n: 1 })).toEqual({
    a: ['Bearer [redacted]'],
    n: 1,
  });
});

describe('more token shapes (AP 6.7)', () => {
  // Built at runtime, so that no scanner takes the test for a leak.
  const samples = [
    `wbr_01h.${'a'.repeat(32)}`,
    `rlr_01h.${'a'.repeat(32)}`,
    `1//${'b'.repeat(40)}`,
    `GOCSPX-${'c'.repeat(24)}`,
    `AKIA${'D'.repeat(16)}`,
    `eyJ${'e'.repeat(12)}.eyJ${'f'.repeat(12)}.${'g'.repeat(12)}`,
    `-----BEGIN RSA PRIVATE KEY-----\n${'h'.repeat(40)}\n-----END RSA PRIVATE KEY-----`,
  ];

  it.each(samples)('removes %s', (sample) => {
    expect(createRedactor().redact(`x ${sample} y`)).toBe('x [redacted] y');
  });

  it('removes the longer of two overlapping secrets first, and secrets in keys', () => {
    const redactor = createRedactor();
    redactor.addSecret('geheim');
    redactor.addSecret('geheim-und-mehr');
    expect(redactor.redact('geheim-und-mehr')).toBe('[redacted]');
    expect(redactor.redactDeep({ geheim: 1 })).toEqual({ '[redacted]': 1 });
  });
});
