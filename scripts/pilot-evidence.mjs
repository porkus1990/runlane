#!/usr/bin/env node
/** Create an empty, local pilot evidence workbook as JSON. Never contacts participants. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const destination = resolve(process.argv[2] ?? 'test-results/pilot-evidence.json');
mkdirSync(resolve(destination, '..'), { recursive: true });
const cases = ['start', 'waiting', 'failure-retry', 'team-roles', 'pull-request-review', 'events'];
const evidence = {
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
  participantSessions: Array.from({ length: 5 }, (_, i) => ({
    participant: `P${i + 1}`,
    consentRecorded: false,
    preparedCli: false,
    selfStarted: null,
    startSeconds: null,
    recognizedBlockage: null,
    blockageSeconds: null,
    successfulChanges: 0,
    cost: null,
    waitSeconds: null,
    reworkMinutes: null,
    notes: '',
  })),
  decision: { solo: 'not-reviewed', team: 'not-reviewed', platforms: {}, openIssues: [] },
};
writeFileSync(destination, `${JSON.stringify(evidence, null, 2)}\n`, { flag: 'wx' });
console.log(`Created empty evidence template at ${destination}`);
