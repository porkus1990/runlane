import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('provider evidence keeps simulated checks and profile access open; stale permissions expire', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'runlane-f05-'));
  try {
    const file = join(dir, 'input.json');
    const output = join(dir, 'report.json');
    const base = {
      service: 'example',
      capability: 'read-profile',
      revision: 'abc',
      apiVersion: 'v1',
      accountType: 'sandbox',
      approvedTarget: 'synthetic',
      expiresAt: '2099-01-01T00:00:00Z',
      checks: {
        localContract: 'passed',
        providerEvidence: 'passed',
        missingRights: 'passed',
        deniedAction: 'passed',
        revocation: 'passed',
        reconnection: 'passed',
        cleanup: 'passed',
      },
      providerEvidenceRef: 'redacted:test-proof',
    };
    await writeFile(
      file,
      JSON.stringify([
        {
          ...base,
          checks: { ...base.checks, providerEvidence: 'open' },
          providerEvidenceRef: undefined,
        },
        { ...base, permissionsChanged: true },
        { ...base, checks: { ...base.checks, localContract: 'open' } },
        { ...base, providerEvidenceRef: ' ' },
      ]),
    );
    const run = spawnSync(process.execPath, ['scripts/plan-evidence.mjs', file, output], {
      encoding: 'utf8',
    });
    assert.equal(run.status, 1);
    const report = JSON.parse(await readFile(output, 'utf8'));
    assert.equal(report.results[0].status, 'open');
    assert.ok(report.results.every((item) => item.status === 'open'));
    await assert.rejects(() =>
      import('node:fs/promises').then((fs) => fs.writeFile(output, '{}', { flag: 'wx' })),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('only complete current provider proof produces live-verified', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'runlane-f05-'));
  try {
    const file = join(dir, 'input.json');
    const base = {
      service: 'example',
      capability: 'write-test',
      revision: 'abc',
      apiVersion: 'v1',
      accountType: 'sandbox',
      approvedTarget: 'synthetic',
      expiresAt: '2099-01-01T00:00:00Z',
      providerEvidenceRef: 'redacted:test-proof',
      checks: Object.fromEntries(
        [
          'localContract',
          'providerEvidence',
          'missingRights',
          'deniedAction',
          'revocation',
          'reconnection',
          'cleanup',
        ].map((k) => [k, 'passed']),
      ),
    };
    await writeFile(file, JSON.stringify(base));
    const reportFile = join(dir, 'report.json');
    const run = spawnSync(process.execPath, ['scripts/plan-evidence.mjs', file, reportFile], {
      encoding: 'utf8',
    });
    assert.equal(run.status, 0);
    assert.equal(JSON.parse(await readFile(reportFile, 'utf8')).results[0].status, 'live-verified');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
