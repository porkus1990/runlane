import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const html = readFileSync(new URL('./pilot-report.html', import.meta.url), 'utf8');
const context = {};
const source = html.match(/<script id="pilot-core">([\s\S]*?)<\/script>/)?.[1];
assert.ok(source, 'The standalone report must contain its evaluator');
runInNewContext(source, context);
const { read, evaluate, forExport } = context.pilot;

function observed() {
  const report = read({ schemaVersion: 1 });
  Object.assign(report.release, {
    version: '0.1.0',
    revision: 'example',
    date: '2026-03-03',
    status: 'pass',
    rollback: 'Restore verified',
    verification: 'Checks recorded',
    currency: 'EUR',
  });
  Object.assign(report.platformResults[0], { status: 'pass', evidence: 'Linux test complete' });
  for (const row of report.technicalCases)
    Object.assign(row, { status: 'pass', evidence: 'Observed' });
  report.duplicateExternalEffects = false;
  report.duplicateEvidence = 'One result in the receiving system';
  for (const [index, row] of report.participantSessions.entries()) {
    Object.assign(row, {
      consentRecorded: true,
      preparedCli: true,
      realCliUsed: index === 0,
      selfStarted: index !== 4,
      startSeconds: index === 4 ? null : 300,
      recognizedBlockage: true,
      blockageSeconds: 10,
      successfulChanges: index === 4 ? 0 : 1,
      cost: 2,
      waitSeconds: 4,
      reworkMinutes: 2,
    });
  }
  return report;
}

test('loads the existing v1 JSON template without crediting its defaults as observations', () => {
  const report = read({
    schemaVersion: 1,
    release: { operator: 'discarded', status: 'not-run' },
    platformResults: [],
    technicalCases: [{ id: 'events', status: 'not-run' }],
    participantSessions: Array.from({ length: 5 }, (_, i) => ({
      participant: `P${i + 1}`,
      consentRecorded: false,
      preparedCli: false,
      successfulChanges: 0,
    })),
    decision: { solo: 'not-reviewed', team: 'not-reviewed', platforms: {}, openIssues: [] },
  });
  const result = evaluate(report);
  assert.equal(report.technicalCases.length, 6);
  assert.equal(report.participantSessions.length, 5);
  assert.equal(report.participantSessions[0].successfulChanges, null);
  assert.equal(result.overall, 'incomplete');
  assert.equal(result.costPerChange, null);
  assert.equal(result.reworkPerChange, null);
  assert.equal(forExport(report).release.operator, '');
  assert.equal(forExport(report).decision.solo, 'not-reviewed');
});

test('uses inclusive timing limits and totals the effort from unsuccessful trials', () => {
  const report = observed();
  const result = evaluate(report);
  assert.equal(result.overall, 'pass');
  assert.equal(result.started, 4);
  assert.equal(result.blockageCount, 5);
  assert.equal(result.cost, 10);
  assert.equal(result.costPerChange, 2.5);
  assert.equal(result.waitPerChange, 5);
  assert.equal(result.reworkPerChange, 2.5);
  assert.equal(
    forExport(report).decision.solo,
    'not-reviewed',
    'Passing does not authorize release',
  );
  report.decision.solo = 'approved';
  report.decision.platforms.linux = 'approved';
  report.decision.platforms.windows = 'approved';
  assert.equal(forExport(report).decision.solo, 'approved');
  assert.equal(forExport(report).decision.platforms.linux, 'approved');
  assert.equal(forExport(report).decision.platforms.windows, 'not-reviewed');
});

test('keeps missing values unknown and invalidates unsupported approvals', () => {
  const report = observed();
  report.participantSessions[4].cost = null;
  report.participantSessions[4].reworkMinutes = null;
  report.participantSessions[4].selfStarted = null;
  report.participantSessions[4].blockageSeconds = null;
  report.participantSessions[0].realCliUsed = null;
  report.duplicateEvidence = '';
  report.decision.solo = 'approved';
  report.decision.team = 'rejected';
  const result = evaluate(report);
  assert.equal(result.overall, 'incomplete');
  for (const criterion of ['starts', 'blockage', 'cli', 'duplicate', 'metrics']) {
    assert.equal(result.criteria[criterion], 'incomplete', criterion);
  }
  assert.equal(result.cost, null);
  assert.equal(result.costPerChange, null);
  assert.equal(result.reworkPerChange, null);
  assert.equal(forExport(report).decision.solo, 'not-reviewed');
  assert.equal(forExport(report).decision.team, 'rejected');
});

test('fails on excluded timing, denied consent and any duplicate external impact', () => {
  const report = observed();
  report.participantSessions[0].consentRecorded = false;
  report.participantSessions[0].startSeconds = 301;
  report.participantSessions[0].blockageSeconds = 10.1;
  report.duplicateExternalEffects = true;
  const result = evaluate(report);
  assert.equal(result.overall, 'fail');
  for (const criterion of ['starts', 'blockage', 'consent', 'duplicate']) {
    assert.equal(result.criteria[criterion], 'fail', criterion);
  }
});

test('preserves linked pilot observations and assistance through export', () => {
  const row = {
    participant: 'P1',
    caseId: 'start',
    status: 'not-run',
    role: '',
    observation: '',
    evidence: '',
    assistance: '',
    cause: '',
    correction: '',
    freshProfileRepeat: '',
  };
  const output = forExport(
    read({
      schemaVersion: 1,
      observations: [row],
      participantSessions: [
        { participant: 'P1', startAssistance: false, blockageAssistance: true },
      ],
    }),
  );
  assert.equal(JSON.stringify(output.observations), JSON.stringify([row]));
  assert.equal(output.participantSessions[0].startAssistance, false);
  assert.equal(output.participantSessions[0].blockageAssistance, true);
});
