import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { evaluateMetrics, deliver, forward } from './check-alerts.mjs';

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

test('Slack and Teams receive only warning names and time, no metrics keys or redirects', async () => {
  const calls = [];
  const post = async (url, init) => {
    calls.push({ url, ...init });
    return new Response('ok');
  };
  await forward('https://hooks.slack.com/services/T1/B1/private', ['budget'], post);
  await forward(
    'https://example.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/abc/triggers/manual/paths/invoke?sig=private',
    ['runner-lost'],
    post,
  );
  assert.equal(calls.length, 2);
  assert.match(calls[0].body, /budget/);
  assert.match(calls[1].body, /runner-lost/);
  for (const call of calls) {
    assert.doesNotMatch(call.body, /private/);
    assert.equal(call.redirect, 'error');
    assert.equal(call.headers.authorization, undefined);
  }
  await assert.rejects(
    forward('https://hooks.slack.com.evil.example/services/T/B/key', ['test'], post),
    /unconfirmed/,
  );
  assert.equal(calls.length, 2);
  await assert.rejects(
    forward('https://hooks.slack.com/services/T/B/private', ['test'], async () => {
      throw new Error('private');
    }),
    (e) => !e.message.includes('private'),
  );
});
