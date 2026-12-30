import { expect, test } from 'vitest';
import { releaseDecision, releaseReceipt } from './release.ts';

const ago = (minutes: number) => new Date(Date.now() - 60_000 * minutes).toISOString();
const revision = 'a'.repeat(40);
const previous = 'b'.repeat(40);
const artifact = 'f'.repeat(64);
const id = '01KDY36W4J7BQRN32WJY4S69JZ';

function receipt() {
  const target = {
    revision,
    artifact,
    previous,
    requests: 1_000,
    errors: 1,
    baseline_rate: 0.001,
    smoke_passed: true,
  };
  return releaseReceipt.parse({
    project: id,
    repository: id,
    run: id,
    card: id,
    policy_version: 1,
    branch: 'main',
    production_authorized_at: ago(25),
    staging: { ...target, deployed_at: ago(60), observed_until: ago(40) },
    production: { ...target, deployed_at: ago(20), observed_until: ago(1) },
    migration: 'none',
    rollback_authorized: true,
  });
}

test('T27 requires matching immutable artifacts, positive sample size, release smoke tests and a completed observation window', () => {
  const data = receipt();
  expect(releaseDecision(data, revision)).toBe('released');
  expect(releaseReceipt.safeParse({ ...data, command: 'arbitrary' }).success).toBe(false);
  expect(
    releaseReceipt.safeParse({ ...data, production: { ...data.production, requests: 0 } }).success,
  ).toBe(false);
  expect(releaseDecision({ ...data, production_authorized_at: ago(50) }, revision)).toBe(
    'release_missing',
  );
  for (const change of [
    { revision: previous },
    { artifact: 'c'.repeat(64) },
    { observed_until: ago(8) },
  ]) {
    expect(
      releaseDecision({ ...data, production: { ...data.production, ...change } }, revision),
    ).toBe('release_missing');
  }
  expect(
    releaseDecision({ ...data, staging: { ...data.staging, smoke_passed: false } }, revision),
  ).toBe('release_unhealthy');
});
test('T28 only verified post-release regressions may suggest a preauthorized reversible rollback', () => {
  const data = receipt();
  data.regression = { revision, observed_at: ago(45) };
  expect(releaseDecision(data, revision)).toBe('released');
  data.regression = { revision: previous, observed_at: ago(5) };
  expect(releaseDecision(data, revision)).toBe('released');
  data.regression = { revision, observed_at: ago(5) };
  expect(releaseDecision(data, revision)).toBe('offer_rollback');
  expect(releaseDecision({ ...data, rollback_authorized: false }, revision)).toBe(
    'release_unhealthy',
  );
  expect(releaseDecision({ ...data, migration: 'irreversible' }, revision)).toBe(
    'release_unhealthy',
  );
  expect(releaseDecision({ ...data, migration: 'unknown' }, revision)).toBe('release_unhealthy');
  data.production.errors = 35;
  delete data.regression;
  expect(releaseDecision(data, revision)).toBe('offer_rollback');
});
