#!/usr/bin/env node
/** Create or evaluate local, anonymized pilot evidence. Never contacts participants. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const cases = ['start', 'waiting', 'failure-retry', 'team-roles', 'pull-request-review', 'events'];
const participants = Array.from({ length: 5 }, (_, i) => `P${i + 1}`);

export function createTemplate() {
  return {
    schemaVersion: 1,
    note: 'Empty template. Populate only with consented, anonymized observations; do not enter credentials or personal identifiers.',
    release: { version: '', revision: '', date: '', operator: '', status: 'not-run', rollback: '' },
    platformResults: [],
    technicalCases: cases.map((id) => ({
      id,
      status: 'not-run',
      evidence: '',
      durationSeconds: null,
      issue: '',
    })),
    participantSessions: participants.map((participant) => ({
      participant,
      consentRecorded: false,
      preparedCli: false,
      selfStarted: null,
      startSeconds: null,
      startAssistance: null,
      recognizedBlockage: null,
      blockageSeconds: null,
      blockageAssistance: null,
      successfulChanges: 0,
      cost: null,
      waitSeconds: null,
      reworkMinutes: null,
      notes: '',
    })),
    observations: participants.flatMap((participant) =>
      cases.map((caseId) => ({
        participant,
        caseId,
        status: 'not-run',
        role: '',
        observation: '',
        evidence: '',
        assistance: '',
        cause: '',
        correction: '',
        freshProfileRepeat: '',
      })),
    ),
    decision: { solo: 'not-reviewed', team: 'not-reviewed', platforms: {}, openIssues: [] },
  };
}

const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const duration = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

export function evaluatePilot(data) {
  const sessions = Array.isArray(data?.participantSessions) ? data.participantSessions : [];
  const observations = Array.isArray(data?.observations) ? data.observations : [];
  const missing = [];
  const startResults = [];
  const blockageResults = [];
  for (const participant of participants) {
    const matching = sessions.filter((row) => row?.participant === participant);
    if (matching.length !== 1) {
      missing.push(`${participant}: expected exactly one session`);
      continue;
    }
    const session = matching[0];
    if (session.consentRecorded !== true) {
      missing.push(`${participant}: consent missing`);
      continue;
    }
    if (
      session.preparedCli !== true ||
      typeof session.selfStarted !== 'boolean' ||
      typeof session.startAssistance !== 'boolean' ||
      !duration(session.startSeconds)
    ) {
      missing.push(`${participant}: start measurement incomplete`);
    } else {
      startResults.push(
        session.selfStarted && !session.startAssistance && session.startSeconds <= 300,
      );
    }
    if (
      typeof session.recognizedBlockage !== 'boolean' ||
      typeof session.blockageAssistance !== 'boolean' ||
      !duration(session.blockageSeconds)
    ) {
      missing.push(`${participant}: blockage measurement incomplete`);
    } else {
      blockageResults.push(
        session.recognizedBlockage && !session.blockageAssistance && session.blockageSeconds <= 10,
      );
    }
    if (
      !Number.isSafeInteger(session.successfulChanges) ||
      session.successfulChanges < 0 ||
      !duration(session.cost) ||
      !duration(session.waitSeconds) ||
      !duration(session.reworkMinutes)
    ) {
      missing.push(`${participant}: effort or successful changes incomplete`);
    }
    for (const caseId of cases) {
      const rows = observations.filter(
        (row) => row?.participant === participant && row?.caseId === caseId,
      );
      if (
        rows.length !== 1 ||
        rows[0].status !== 'completed' ||
        !nonempty(rows[0].role) ||
        !nonempty(rows[0].observation) ||
        !nonempty(rows[0].evidence) ||
        !nonempty(rows[0].assistance)
      ) {
        missing.push(`${participant}/${caseId}: observation incomplete or duplicated`);
      } else if (
        nonempty(rows[0].correction) &&
        (!nonempty(rows[0].cause) || !nonempty(rows[0].freshProfileRepeat))
      ) {
        missing.push(`${participant}/${caseId}: correction needs cause and fresh-profile repeat`);
      }
    }
  }
  if (sessions.length !== 5) missing.push('Expected exactly five session rows');
  if (observations.length !== 30) missing.push('Expected exactly 30 observation rows');
  const result = (values, required) => ({
    status:
      values.length < 5 ? 'open' : values.filter(Boolean).length >= required ? 'passed' : 'failed',
    measured: values.length,
    passed: values.filter(Boolean).length,
    required,
  });
  return {
    start: result(startResults, 4),
    blockage: result(blockageResults, 5),
    observations: { status: missing.length === 0 ? 'complete' : 'open', missing },
    overall: missing.length
      ? 'open'
      : startResults.filter(Boolean).length >= 4 && blockageResults.filter(Boolean).length === 5
        ? 'passed'
        : 'failed',
    liveEvidence: 'not-assessed',
  };
}

export function createEvidenceFile(path) {
  const destination = resolve(path);
  mkdirSync(resolve(destination, '..'), { recursive: true });
  writeFileSync(destination, `${JSON.stringify(createTemplate(), null, 2)}\n`, { flag: 'wx' });
  return destination;
}

function main() {
  if (process.argv[2] === '--evaluate') {
    if (!process.argv[3] || process.argv[4])
      throw new Error('Usage: pilot-evidence.mjs --evaluate <file>');
    console.log(
      JSON.stringify(
        evaluatePilot(JSON.parse(readFileSync(resolve(process.argv[3]), 'utf8'))),
        null,
        2,
      ),
    );
    return;
  }
  if (process.argv.length > 3) throw new Error('Usage: pilot-evidence.mjs [new-file]');
  const destination = createEvidenceFile(process.argv[2] ?? 'test-results/pilot-evidence.json');
  console.log(`Created empty evidence template at ${destination}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
