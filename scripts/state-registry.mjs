/** Build a traceable inventory; historical results are not a current approval.
 * Usage: node scripts/state-registry.mjs [reference/states.json] > registry.json
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const read = (p) => readFileSync(p);
const hash = (p) => createHash('sha256').update(read(p)).digest('hex');
const csv = (p) =>
  read(p)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.split(';'));
export function buildRegistry(catalogPath) {
  const base = csv('docs/reference/ausbau-states.csv');
  const checks = new Map(csv('docs/reference/live-checksums.csv').map((r) => [r[0], r]));
  const live = new Map(csv('docs/reference/live-states.csv').map((r) => [r[0], r]));
  const catalog = catalogPath ? JSON.parse(read(catalogPath)) : null;
  const entries = new Map((catalog?.reference ?? []).map((r) => [`${r.name}-${r.width}`, r]));
  if (
    base.length !== 134 ||
    new Set(base.map((r) => r[0])).size !== 134 ||
    checks.size !== 134 ||
    live.size !== 38 ||
    (catalog && entries.size !== 134)
  )
    throw new Error('Incomplete or duplicate state inventory');
  const cases = base.map((r) => {
    const [key, label, width, status, pixels, area, next] = r;
    const checksum = checks.get(key),
      special = live.get(key),
      state = entries.get(key);
    if (!checksum || (catalog && !state)) throw new Error(`Missing state ${key}`);
    const sourceFile = state && catalogPath ? resolve(dirname(catalogPath), state.file) : null;
    const captured = sourceFile ? hash(sourceFile) : null;
    return {
      capturedReferenceSha256: captured,
      matchesOriginal: captured === null ? null : captured === checksum[3],
      key,
      label,
      width: Number(width),
      height: state?.height ?? (Number(width) === 1440 ? 940 : 844),
      action: state?.actions ?? null,
      view: state?.view ?? null,
      role: 'owner (local API fixture)',
      language: 'de-DE',
      data: 'HTML sample / local synthetic API fixture',
      expectedEffect: special?.[10] || next,
      referencePngSha256: checksum[3],
      historicalAppPngSha256: checksum[4],
      historical: { status, differentPixels: Number(pixels), area },
      special: special
        ? {
            currentHistoricalPixels: Number(special[4]),
            addedFields: Number(special[9]),
            writes: special[10] || null,
            category:
              Number(special[4]) === 0 ? 'strict' : Number(special[9]) > 0 ? 'form' : 'text',
            geometry: 'Requires fresh layout measurement and human review',
          }
        : null,
      pdfPage: { home: 1, fix: 2, review: 3, board: 4, apps: 5 }[key.replace(/-\d+$/, '')] ?? null,
      decision: 'open: current capture and approval required',
    };
  });
  return {
    sourceHashes: Object.fromEntries(
      [
        'docs/reference/Runlane.html',
        'docs/reference/Runlane-Mockups.pdf',
        'docs/reference/ausbau-states.csv',
        'docs/reference/live-checksums.csv',
        'docs/reference/live-states.csv',
      ].map((p) => [p, hash(p)]),
    ),
    catalog: catalogPath ?? null,
    cases,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(buildRegistry(process.argv[2]), null, 2));
