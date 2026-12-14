import type { AppContext } from '../context.ts';
import { readAgents } from './agents.ts';
import {
  diagnosticsExportSchema,
  diagnosticsSchema,
  noticeCodes,
  type AgentSnapshot,
  type Diagnostics,
  type DiagnosticsExport,
  type SystemSnapshot,
} from './schema.ts';
import { bounded, readSystem } from './system.ts';

const DAY_MS = 24 * 60 * 60_000;
const MINIMUM_FREE_BYTES = 1024 ** 3;
const unknownAgents: AgentSnapshot[] = [
  { executor: 'codex-cli', login: 'unknown', online: 0, busy: 0, offline: 0 },
  { executor: 'claude-code', login: 'unknown', online: 0, busy: 0, offline: 0 },
];

function readRunCounts(ctx: AppContext, now: Date): Diagnostics['runs24h'] {
  const counts = ctx.db.$client
    .prepare(
      `
    SELECT
      COUNT(CASE WHEN status = 'succeeded' THEN 1 END) AS succeeded,
      COUNT(CASE WHEN status = 'failed' THEN 1 END) AS failed,
      COUNT(CASE WHEN status = 'timed_out' THEN 1 END) AS timed_out,
      COUNT(CASE WHEN status = 'cancelled' THEN 1 END) AS cancelled
    FROM runs
    WHERE finished_at > ? AND finished_at <= ?
  `,
    )
    .get(new Date(now.getTime() - DAY_MS).toISOString(), now.toISOString());
  return diagnosticsSchema.shape.runs24h.parse(counts);
}

function collectNotices(
  system: SystemSnapshot,
  agents: AgentSnapshot[],
  runs24h: Diagnostics['runs24h'],
  invalidBackup: boolean,
  agentsFailed: boolean,
): Diagnostics['notices'] {
  const { db, git, freeBytes, backupEnabled, lastBackupAt, backupState } = system;
  const flags: Record<(typeof noticeCodes)[number], boolean> = {
    db_error: db === 'error',
    git_missing: git === 'error',
    storage_low: freeBytes !== null && freeBytes < MINIMUM_FREE_BYTES,
    storage_unknown: freeBytes === null,
    backup_missing: backupEnabled && lastBackupAt === null && backupState === 'unknown',
    backup_stale: backupState === 'stale',
    backup_invalid: invalidBackup,
    runner_offline: agents.some(({ offline }) => offline > 0),
    cli_missing: agents.some(({ login }) => login === 'unavailable'),
    login_unknown: agents.some(
      ({ login, online, busy }) => login === 'unknown' && online + busy > 0,
    ),
    login_required: agents.some(({ login }) => login === 'signedOut'),
    partial:
      db !== 'ok' ||
      git === 'unknown' ||
      freeBytes === null ||
      backupState === 'error' ||
      system.version === null ||
      system.node === null ||
      system.environment === 'unknown' ||
      runs24h === null ||
      agentsFailed,
  };
  return noticeCodes.filter((notice) => flags[notice]);
}

export async function readDiagnostics(ctx: AppContext, now = new Date()): Promise<Diagnostics> {
  let invalidBackup = false;
  const [system, agents, runs24h] = await Promise.all([
    readSystem(ctx, now, () => {
      invalidBackup = true;
    }),
    bounded(() => readAgents(ctx, now.getTime()), null),
    bounded(() => readRunCounts(ctx, now), null),
  ]);

  const agentRows = agents ?? unknownAgents;
  return diagnosticsSchema.parse({
    schema: 1,
    checkedAt: now.toISOString(),
    system,
    agents: agentRows,
    runs24h,
    notices: collectNotices(system, agentRows, runs24h, invalidBackup, agents === null),
  });
}

export function exportDiagnostics(snapshot: Diagnostics): DiagnosticsExport {
  const { version, node, platform, environment, db, git, backupState } = snapshot.system;
  return diagnosticsExportSchema.parse({
    schema: snapshot.schema,
    checkedAt: snapshot.checkedAt,
    version,
    node,
    platform,
    environment,
    db,
    git,
    backupState,
    runs24h: snapshot.runs24h,
    notices: snapshot.notices,
  });
}
