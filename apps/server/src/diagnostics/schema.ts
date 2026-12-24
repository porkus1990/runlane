import { z } from 'zod';

export const noticeCodes = [
  'db_error',
  'git_missing',
  'storage_low',
  'storage_unknown',
  'backup_missing',
  'backup_stale',
  'backup_invalid',
  'backup_failed',
  'runner_offline',
  'cli_missing',
  'login_unknown',
  'login_required',
  'issue_sync_truncated',
  'issue_sync_paused',
  'sync_failing',
  'sync_conflicts_open',
  'sync_webhook_rejected',
  'tokens_unlimited',
  'tokens_global_write',
  'tokens_global_runner',
  'tokens_expiring',
  'secrets_all_runners',
  'plugin_sources_open',
  'oidc_owner_unbound',
  'retention_missing',
  'notifications_failed',
  'members_without_access',
  'partial',
] as const;

export const utcTimestamp = z.iso.datetime();
const count = z.number().int().nonnegative();
const platform = z.enum(['linux', 'darwin', 'win32', 'unknown']);
const environment = z.enum(['container', 'wsl', 'native', 'unknown']);
const probeState = z.enum(['ok', 'error', 'unknown']);
const backupState = z.enum(['ok', 'stale', 'disabled', 'unknown', 'error']);
const version = z
  .string()
  .regex(/^\d+\.\d+\.\d+(?:-alpha\.\d+)?$/)
  .nullable();
const notices = z.array(z.enum(noticeCodes)).refine((codes) => {
  const ordered = noticeCodes.filter((code) => codes.includes(code));
  return codes.length === ordered.length && ordered.every((code, index) => codes[index] === code);
}, 'Expected unique notices in contract order');

export const systemSnapshotSchema = z.strictObject({
  version,
  revision: z
    .string()
    .regex(/^[0-9a-f]{7,40}$/)
    .nullable(),
  node: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/)
    .nullable(),
  platform,
  environment,
  db: probeState,
  git: probeState,
  gitVersion: z
    .string()
    .regex(/^\d+\.\d+\.\d+(?:\.\d+)?$/)
    .nullable(),
  freeBytes: count.nullable(),
  backupEnabled: z.boolean(),
  lastBackupAt: utcTimestamp.nullable(),
  backupState,
});

const counts = { online: count, busy: count, offline: count };
export const agentSnapshotSchema = z.discriminatedUnion('executor', [
  z.strictObject({
    executor: z.literal('codex-cli'),
    ...counts,
    login: z.enum(['chatgpt', 'apiKey', 'signedOut', 'unavailable', 'unknown']),
  }),
  z.strictObject({
    executor: z.literal('claude-code'),
    ...counts,
    login: z.enum(['connected', 'signedOut', 'unavailable', 'unknown']),
  }),
]);

export const agentsSnapshotSchema = z
  .array(agentSnapshotSchema)
  .length(2)
  .refine(
    (agents) => agents[0]?.executor === 'codex-cli' && agents[1]?.executor === 'claude-code',
    'Expected the Codex and Claude rows in contract order',
  );

const runs24h = z
  .strictObject({
    succeeded: count,
    failed: count,
    timed_out: count,
    cancelled: count,
  })
  .nullable();

/** API tokens that need attention (HS-4); counts only, never names or values. */
export const tokensSnapshotSchema = z.strictObject({
  unlimited: count,
  globalWrite: count,
  globalRunner: count,
  expiringSoon: count,
});

export const diagnosticsSchema = z.strictObject({
  schema: z.literal(1),
  checkedAt: utcTimestamp,
  system: systemSnapshotSchema,
  agents: agentsSnapshotSchema,
  runs24h,
  tokens: tokensSnapshotSchema,
  /** Notifications that did not arrive in the last 24 hours (HA-4); a count, never content. */
  notificationsFailed24h: count.optional(),
  /** Active members without any project membership (HD-4); a count, never names. */
  membersWithoutAccess: count.optional(),
  /** Stored files (attachments and changes of runs) per project, largest first; not exported. */
  storage: z
    .array(z.strictObject({ project: z.string(), files: count, bytes: count }))
    .max(20)
    .optional(),
  notices,
});

export const diagnosticsExportSchema = z.strictObject({
  schema: z.literal(1),
  checkedAt: utcTimestamp,
  version,
  node: systemSnapshotSchema.shape.node,
  platform,
  environment,
  db: probeState,
  git: probeState,
  backupState,
  runs24h,
  notices,
});

export type SystemSnapshot = z.infer<typeof systemSnapshotSchema>;
export type TokensSnapshot = z.infer<typeof tokensSnapshotSchema>;
export type AgentSnapshot = z.infer<typeof agentSnapshotSchema>;
export type Diagnostics = z.infer<typeof diagnosticsSchema>;
export type DiagnosticsExport = z.infer<typeof diagnosticsExportSchema>;
