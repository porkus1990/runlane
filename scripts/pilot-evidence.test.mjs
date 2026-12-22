import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEvidenceFile, createTemplate, evaluatePilot } from './pilot-evidence.mjs';

function filled() {
  const data = createTemplate();
  for (const session of data.participantSessions)
    Object.assign(session, {
      consentRecorded: true,
      preparedCli: true,
      selfStarted: true,
      startSeconds: 300,
      startAssistance: false,
      recognizedBlockage: true,
      blockageSeconds: 10,
      blockageAssistance: false,
      successfulChanges: 1,
      cost: 0,
      waitSeconds: 0,
      reworkMinutes: 0,
    });
  for (const row of data.observations)
    Object.assign(row, {
      status: 'completed',
      role: 'role',
      observation: 'observed',
      evidence: 'sanitized reference',
      assistance: 'none',
    });
  return data;
}

test('template retains technical cases and sessions and adds 30 linked observations', () => {
  const data = createTemplate();
  assert.equal(data.technicalCases.length, 6);
  assert.equal(data.participantSessions.length, 5);
  assert.equal(data.observations.length, 30);
  assert.equal(evaluatePilot(data).overall, 'open');
});

test('thresholds, missing consent, missing and duplicate observations remain explicit', () => {
  const data = filled();
  assert.equal(evaluatePilot(data).overall, 'passed');
  data.participantSessions[0].startSeconds = 301;
  assert.equal(evaluatePilot(data).start.status, 'passed');
  data.participantSessions[1].startAssistance = true;
  assert.equal(evaluatePilot(data).start.status, 'failed');
  data.participantSessions[2].blockageSeconds = 11;
  assert.equal(evaluatePilot(data).blockage.status, 'failed');
  data.participantSessions[0].consentRecorded = false;
  assert.equal(evaluatePilot(data).overall, 'open');
  data.participantSessions[0].consentRecorded = true;
  data.observations[0] = { ...data.observations[1] };
  assert.equal(evaluatePilot(data).overall, 'open');
});

test('correction requires cause and a fresh profile repeat', () => {
  const data = filled();
  data.observations[0].correction = 'correction';
  assert.equal(evaluatePilot(data).overall, 'open');
  Object.assign(data.observations[0], { cause: 'cause', freshProfileRepeat: 'repeat reference' });
  assert.equal(evaluatePilot(data).overall, 'passed');
});

test('creating a template does not overwrite existing evidence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pilot-evidence-'));
  try {
    const file = join(dir, 'pilot.json');
    writeFileSync(file, 'original');
    assert.throws(() => createEvidenceFile(file), { code: 'EEXIST' });
    assert.equal(readFileSync(file, 'utf8'), 'original');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
