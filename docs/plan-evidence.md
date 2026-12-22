# Reproducible plan evidence

## A01 local baseline

Run `node scripts/solo-baseline.mjs test-results/plan/A01/<revision>/<attempt>` from the checkout. The script runs local synthetic tests and the board measurement at 100, 1,000 and 10,000 cards, and saves per-check logs plus `baseline.json`. Use a new attempt directory for every run. Results describe the current revision; `docs/reference/measurements.json` remains historical reference data. A skipped browser check is recorded as skipped with its reason and cannot establish browser or live acceptance. Test fixtures use temporary data and clean it up.

## F05 provider evidence

Keep one JSON row per service and capability. Include `service`, `capability`, `revision`, `apiVersion`, `accountType`, `approvedTarget`, `expiresAt`, `providerEvidenceRef`, and `checks`. The check keys are `localContract`, `providerEvidence`, `missingRights`, `deniedAction`, `revocation`, `reconnection`, and `cleanup`; each must be `passed` for a live status. Use a redacted evidence reference, never credentials or raw provider responses. `permissionsChanged: true`, an expired date, missing fields, simulated-only results, or a successful profile read without provider evidence leaves status `open`.

Validate offline with `node scripts/plan-evidence.mjs evidence.json report.json`. Output uses exclusive creation, so a report cannot silently overwrite a prior attempt. This command makes no provider calls and performs no delivery or write action. Local contract results and provider evidence remain distinct.
