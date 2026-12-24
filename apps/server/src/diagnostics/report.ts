import { membersWithoutAccess } from '../team/orphans.ts';
import type { AppContext } from '../context.ts';
import { backupHealth } from '../backup/state.ts';
import { issueSyncService } from '../issues/service.ts';
import { syncNoticeFlags } from '../sync/engine/stats.ts';
import { webhookRejectedFlag } from '../sync/webhooks.ts';
import { readAgents } from './agents.ts';
import {
  diagnosticsExportSchema,
  diagnosticsSchema,
  noticeCodes,
  type AgentSnapshot,
  type Diagnostics,
  type DiagnosticsExport,
  type SystemSnapshot,
  type TokensSnapshot,
} from './schema.ts';
import { readSourcePolicy } from '../plugins/source-policy.ts';
import { oidcOwnerBound } from '../auth/oidc-owner.ts';
import { readKeyScope } from '../runs/key-scope.ts';
import { tokenFlags } from '../auth/token-policy.ts';
import { retentionMissing } from '../retention/service.ts';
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

function readStorage(ctx: AppContext): Diagnostics['storage'] {
  return ctx.db.$client
    .prepare(
      `
    SELECT projects.name AS project, COUNT(*) AS files, SUM(attachments.size) AS bytes
    FROM attachments
    LEFT JOIN runs ON runs.id = attachments.run_id
    JOIN cards ON cards.id = COALESCE(attachments.card_id, runs.card_id)
    JOIN projects ON projects.id = cards.project_id
    GROUP BY projects.id
    ORDER BY bytes DESC
    LIMIT 20
  `,
    )
    .all() as NonNullable<Diagnostics['storage']>;
}

function readTokens(ctx: AppContext, now: Date): TokensSnapshot {
  const total: TokensSnapshot = {
    unlimited: 0,
    globalWrite: 0,
    globalRunner: 0,
    expiringSoon: 0,
  };
  for (const token of ctx.repos.apiTokens.list()) {
    const flags = tokenFlags(token, now);
    if (flags.unlimited) total.unlimited++;
    if (flags.globalWrite) total.globalWrite++;
    if (flags.globalRunner) total.globalRunner++;
    if (flags.expiringSoon) total.expiringSoon++;
  }
  return total;
}

function collectNotices(
  ctx: AppContext,
  system: SystemSnapshot,
  agents: AgentSnapshot[],
  runs24h: Diagnostics['runs24h'],
  invalidBackup: boolean,
  agentsFailed: boolean,
  issueSync: { truncated: boolean; paused: boolean },
  sync: { failing: boolean; conflictsOpen: boolean },
  tokens: TokensSnapshot,
  noRetention: boolean,
  notificationsFailed: number,
  membersWithoutAccess: number,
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
    backup_failed: backupHealth(ctx).failed || backupHealth(ctx).hookFailed,
    runner_offline: agents.some(({ offline }) => offline > 0),
    cli_missing: agents.some(({ login }) => login === 'unavailable'),
    login_unknown: agents.some(
      ({ login, online, busy }) => login === 'unknown' && online + busy > 0,
    ),
    login_required: agents.some(({ login }) => login === 'signedOut'),
    issue_sync_truncated: issueSync.truncated,
    issue_sync_paused: issueSync.paused,
    sync_failing: sync.failing,
    sync_conflicts_open: sync.conflictsOpen,
    // Many refused webhook signatures in 24 hours: a wrong secret at the other system, or someone guessing.
    sync_webhook_rejected: webhookRejectedFlag(ctx),
    tokens_unlimited: tokens.unlimited > 0,
    tokens_global_write: tokens.globalWrite > 0,
    tokens_global_runner: tokens.globalRunner > 0,
    tokens_expiring: tokens.expiringSoon > 0,
    // A secret released for every runner (HW-3): a deliberate choice, but worth saying.
    secrets_all_runners: ctx.repos.connections
      .list()
      .some((c) => c.secret_ref !== null && readKeyScope(c.config).mode === 'all'),
    // Plugins from outside the repository can be installed from anywhere: say so until limited.
    plugin_sources_open:
      readSourcePolicy(ctx) === null &&
      ctx.repos.plugins.list().some((plugin) => plugin.source !== 'builtin'),
    // The configured owner subject has not been confirmed by a sign-in yet (typo, wrong provider).
    oidc_owner_unbound: !oidcOwnerBound(ctx),
    retention_missing: noRetention,
    notifications_failed: notificationsFailed > 0,
    members_without_access: membersWithoutAccess > 0,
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
  const issueSync = issueSyncService(ctx).summary();
  const sync = syncNoticeFlags(ctx);
  const tokens = readTokens(ctx, now);
  const noRetention = await bounded(async () => retentionMissing(ctx), false);
  const notificationsFailed = await bounded(
    async () =>
      ctx.repos.notificationDeliveries.countProblemsSince(
        new Date(now.getTime() - DAY_MS).toISOString(),
      ),
    0,
  );
  const orphans = await bounded(async () => membersWithoutAccess(ctx).length, 0);
  const storage = await bounded(async () => readStorage(ctx), []);
  return diagnosticsSchema.parse({
    schema: 1,
    checkedAt: now.toISOString(),
    system,
    agents: agentRows,
    runs24h,
    tokens,
    notificationsFailed24h: notificationsFailed,
    membersWithoutAccess: orphans,
    ...(storage?.length ? { storage } : {}),
    notices: collectNotices(
      ctx,
      system,
      agentRows,
      runs24h,
      invalidBackup,
      agents === null,
      { truncated: issueSync.truncated, paused: issueSync.paused_until !== null },
      sync,
      tokens,
      noRetention,
      notificationsFailed,
      orphans,
    ),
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
