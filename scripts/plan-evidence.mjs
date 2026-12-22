#!/usr/bin/env node
/** Validate provider evidence without contacting providers or performing actions. */
import { readFileSync, writeFileSync } from 'node:fs';

const input = process.argv[2];
if (!input) {
  console.error('Usage: node scripts/plan-evidence.mjs <evidence.json> [report.json]');
  process.exit(2);
}
const evidence = JSON.parse(readFileSync(input, 'utf8'));
const required = [
  'service',
  'capability',
  'revision',
  'apiVersion',
  'accountType',
  'approvedTarget',
  'expiresAt',
];
const rows = Array.isArray(evidence) ? evidence : [evidence];
if (!rows.length) throw new Error('Empty evidence list');
const present = (value) => typeof value === 'string' && value.trim().length > 0;
const results = rows.map((row, index) => {
  const missing = required.filter((key) => !present(row[key]));
  const checks = row.checks ?? {};
  const localPassed = checks.localContract === 'passed';
  const livePassed = checks.providerEvidence === 'passed' && present(row.providerEvidenceRef);
  const current = !row.permissionsChanged && Date.parse(row.expiresAt) > Date.now();
  const fields = ['missingRights', 'deniedAction', 'revocation', 'reconnection', 'cleanup'];
  const untested = fields.filter((key) => checks[key] !== 'passed');
  const status = missing.length
    ? 'open'
    : localPassed && livePassed && current && untested.length === 0
      ? 'live-verified'
      : 'open';
  return {
    index,
    service: row.service ?? null,
    capability: row.capability ?? null,
    localContract: localPassed ? 'passed' : 'open',
    providerEvidence: livePassed ? 'passed' : 'open',
    status,
    missing,
    untested,
    stale: !current,
  };
});
const report = { schemaVersion: 1, generatedAt: new Date().toISOString(), results };
const output = process.argv[3];
if (output) writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify(report, null, 2));
if (results.some((r) => r.status !== 'live-verified')) process.exitCode = 1;
