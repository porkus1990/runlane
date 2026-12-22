import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { evaluateMetrics, deliver } from './check-alerts.mjs';

test('local receiver records backup, budget, runner and queue alarms', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'runlane-alert-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'received.jsonl');
  deliver(
    file,
    evaluateMetrics(
      [
        'runlane_backup_enabled 1',
        'runlane_last_backup_timestamp_seconds 500',
        'runlane_budget_warning 1',
        'runlane_runs_lost_last_hour 2',
        'runlane_queued_runs 8',
        'runlane_runners_online 0',
      ].join('\n'),
      100000,
    ),
  );
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).warnings, [
    'backup-overdue',
    'budget',
    'runner-lost',
    'queue-blocked',
  ]);
  assert.throws(() => evaluateMetrics('runlane_backup_enabled 1'), /metric/);
});
