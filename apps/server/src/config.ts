import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { DEFAULT_PORT, passwordSchema } from '@runlane/shared';
import { aliasEnv, ENV_PREFIX, readSecretEnv } from './env.ts';

/** Repository root; relative paths in the configuration start here. */
export const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

/** Comma-separated names or addresses with an optional prefix length. Checked entry by entry, so in linear time. */
function isProxyList(value: string): boolean {
  return value.split(',').every((part) => {
    const entry = part.trim();
    if (['loopback', 'linklocal', 'uniquelocal'].includes(entry)) return true;
    const [address = '', prefix, ...rest] = entry.split('/');
    if (rest.length || (prefix !== undefined && !/^\d{1,3}$/.test(prefix))) return false;
    return /^[0-9A-Fa-f.:]+$/.test(address) && /[.:]/.test(address);
  });
}

/**
 * Keys are the preferred names. The deprecated `WERKBANK_<X>` alias is resolved by `aliasEnv`
 * before parsing, so the checks below are the same for both spellings. Example: `RUNLANE_PORT=4400`
 * and `WERKBANK_PORT=4400` both set the port; if both are set, `RUNLANE_PORT` wins.
 */
const envSchema = z.object({
  RUNLANE_GRAPH_ENABLED: optional(z.enum(['0', '1'])),
  RUNLANE_OIDC_ISSUER: optional(z.url({ protocol: /^https$/ })),
  RUNLANE_OIDC_CLIENT_ID: optional(z.string().min(1)),
  RUNLANE_OIDC_CLIENT_SECRET: optional(z.string().min(1)),
  RUNLANE_OIDC_OWNER_SUB: optional(z.string().min(1)),
  RUNLANE_OIDC_REQUIRED: optional(z.enum(['0', '1'])),
  RUNLANE_OIDC_MFA_ACR: optional(z.string().regex(/^\S+$/)),
  RUNLANE_OIDC_MFA_MAX_AGE_SECONDS: optional(z.coerce.number().int().positive()),
  RUNLANE_OIDC_ACR_VALUES: optional(z.string().min(1)),
  RUNLANE_OIDC_MAX_AGE: optional(z.coerce.number().int().min(1).max(31_536_000)),
  RUNLANE_TEAM: optional(z.enum(['0', '1'])),
  RUNLANE_EMBEDDED_RUNNER: optional(z.enum(['0', '1'])),
  RUNLANE_RUNNER_PAIRING: optional(z.enum(['0', '1'])),
  RUNLANE_RUNNER_DIST: optional(z.string()),
  RUNLANE_RUNNER_SETUP: optional(z.string()),
  RUNLANE_SESSION_HOURS: optional(z.coerce.number().int().min(1).max(720)),
  /** Idle timeout in minutes (HS-10); `0` switches it off. */
  RUNLANE_SESSION_IDLE_MINUTES: optional(
    z.coerce
      .number()
      .int()
      .refine((v) => v === 0 || (v >= 5 && v <= 10080), 'must be 0 or between 5 and 10080'),
  ),
  RUNLANE_METRICS_TOKEN: optional(z.string().min(32)),
  RUNLANE_AUDIT_RETENTION_DAYS: optional(z.coerce.number().int().min(1).max(3650)),
  /** Retention in days per table (HD-1); `0` or unset keeps everything. */
  RUNLANE_RETENTION_RUN_EVENTS_DAYS: optional(z.coerce.number().int().min(0).max(3650)),
  RUNLANE_RETENTION_CARD_EVENTS_DAYS: optional(z.coerce.number().int().min(0).max(3650)),
  RUNLANE_RETENTION_RUNS_DAYS: optional(z.coerce.number().int().min(0).max(3650)),
  /** Each audit batch is written here as JSONL before it is deleted. */
  RUNLANE_AUDIT_EXPORT_BEFORE_DELETE_DIR: optional(z.string()),
  RUNLANE_RETENTION_ORPHAN_ATTACHMENTS: optional(z.enum(['0', '1'])),
  RUNLANE_RETENTION_VACUUM: optional(z.enum(['0', '1'])),
  RUNLANE_PORT: optional(z.coerce.number().int().min(0).max(65535)),
  RUNLANE_HOST: optional(z.string()),
  RUNLANE_PUBLIC_URL: optional(z.url()),
  /** Extra browser origins besides the public URL, comma separated, http(s) only, no path. */
  RUNLANE_ALLOWED_ORIGINS: optional(
    z
      .string()
      .max(2000)
      .refine((value) => parseOrigins(value) !== null, 'invalid origin list'),
  ),
  /**
   * Behind a reverse proxy: its addresses or networks, comma separated, or `loopback`,
   * `linklocal`, `uniquelocal`. A mere number of hops is not accepted: Fastify ignores it, because
   * it cannot tell a proxy from a client that reaches the server directly.
   */
  RUNLANE_TRUST_PROXY: optional(z.string().refine(isProxyList, { error: 'Invalid proxy list' })),
  RUNLANE_DATA: optional(z.string()),
  RUNLANE_MASTER_KEY: optional(z.string()),
  /** `1`: the master key must come from the environment or a secret file, never from `master.key` next to the data. */
  RUNLANE_REQUIRE_EXTERNAL_KEY: optional(z.enum(['0', '1'])),
  RUNLANE_BACKUP: optional(z.enum(['0', '1'])),
  RUNLANE_BACKUP_DIR: optional(z.string()),
  /**
   * Command run after every successful automatic backup, with the backup folder as last argument.
   * Split at spaces, started without a shell (no quoting, no variables).
   */
  RUNLANE_BACKUP_POST_COMMAND: optional(z.string().max(1000)),
  RUNLANE_BACKUP_POST_TIMEOUT_SECONDS: optional(z.coerce.number().int().min(1).max(3600)),
  RUNLANE_LOG_LEVEL: optional(
    z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']),
  ),
  RUNLANE_OWNER_EMAIL: optional(z.email()),
  RUNLANE_OWNER_PASSWORD: optional(passwordSchema),
  /** Fixes the one-time setup token; meant for automated tests. */
  RUNLANE_SETUP_TOKEN: optional(z.string().min(16)),
  RUNLANE_WEB_DIST: optional(z.string()),
  RUNLANE_BROWSER_EVIDENCE: optional(z.string()),
  RUNLANE_RELEASE_EVIDENCE_DIR: optional(z.string()),
  RUNLANE_RELEASE_REQUEST_DIR: optional(z.string()),
  RUNLANE_PROTECTED_MERGE_DIR: optional(z.string()),
  RUNLANE_RELEASE_WORKER: optional(z.enum(['0', '1'])),
  /** `/ready` fails below this free space (0 disables the check). */
  RUNLANE_READY_MIN_FREE_MB: optional(z.coerce.number().int().min(0).max(10_000_000)),
  RUNLANE_READY_MIN_FREE_PERCENT: optional(z.coerce.number().min(0).max(100)),
  /** Longest lifetime of an API token in days; new tokens default to 90 days (at most this). */
  RUNLANE_TOKEN_MAX_DAYS: optional(z.coerce.number().int().min(1).max(3650)),
  /** Lifetime of a one-time worker token in minutes (HW-1). */
  RUNLANE_WORKER_TOKEN_TTL_MINUTES: optional(z.coerce.number().int().min(5).max(240)),
  /** Requests per minute and API token (0 disables the limit). */
  RUNLANE_TOKEN_RATE_PER_MINUTE: optional(z.coerce.number().int().min(0).max(1_000_000)),
  /** Time the server gets to stop cleanly on SIGTERM/SIGINT before it exits hard. */
  RUNLANE_SHUTDOWN_TIMEOUT_SECONDS: optional(z.coerce.number().int().min(5).max(120)),
  /** Days a run may wait for an answer or a decision before it expires (HL-5); 0 = never. */
  RUNLANE_PARKED_DAYS: optional(z.coerce.number().int().min(0).max(365)),
  /** Automatic retries of a run after a transient failure (HL-7); 0 = off. */
  RUNLANE_RETRY_MAX_ATTEMPTS: optional(z.coerce.number().int().min(0).max(10)),
  /** Base of the exponential backoff between automatic retries, in seconds (HL-7). */
  RUNLANE_RETRY_BASE_SECONDS: optional(z.coerce.number().int().min(1).max(900)),
  /** Minutes a silent runner keeps its runs before they are given up (P4-2). */
  RUNLANE_RUNNER_GRACE_MIN: optional(z.coerce.number().int().min(2).max(720)),
  /** Sync runs (pull, discovery) that may run at the same time (SY-3a). */
  RUNLANE_SYNC_MAX_PARALLEL: optional(z.coerce.number().int().min(1).max(16)),
  /** Seconds between the cheap change checks of the sync sources (5 to 3600); 0 = off. */
  RUNLANE_SYNC_PROBE_SECONDS: optional(
    z.coerce
      .number()
      .int()
      .max(3600)
      .refine((v) => v === 0 || v >= 5, 'must be 0 or 5 to 3600'),
  ),
  /** Issue mirroring runs on the generic sync engine (connector `git-issues`, SY-6) instead of the old service. */
  RUNLANE_ISSUE_SYNC_ENGINE: optional(z.enum(['0', '1'])),
  /** Attempts to send one outgoing sync change before it becomes a dead letter (SY-3b). */
  RUNLANE_SYNC_PUSH_MAX_ATTEMPTS: optional(z.coerce.number().int().min(1).max(20)),
  /** Retries of a notification after a transient failure (HA-4); 0 = no retry. */
  RUNLANE_NOTIFY_MAX_ATTEMPTS: optional(z.coerce.number().int().min(0).max(10)),
  /** First delay of the notification backoff in seconds; later delays grow (HA-4). */
  RUNLANE_NOTIFY_RETRY_BASE_SECONDS: optional(z.coerce.number().int().min(1).max(3600)),
  /** Days sent delivery rows are kept; failed and dead ones three times as long; 0 = forever. */
  RUNLANE_RETENTION_NOTIFICATIONS_DAYS: optional(z.coerce.number().int().min(0).max(3650)),
  /** Days finished sync runs are kept; resolved sync conflicts three times as long; 0 = forever (SY-2). */
  RUNLANE_RETENTION_SYNC_RUNS_DAYS: optional(z.coerce.number().int().min(0).max(3650)),
  /** Days the plugin call logs (tool inputs) are kept; 0 = forever. */
  RUNLANE_RETENTION_PLUGIN_CALLS_DAYS: optional(z.coerce.number().int().min(0).max(3650)),
});

/** Parses a comma separated list of http(s) origins; null if any entry is not a bare origin. */
export function parseOrigins(value: string): string[] | null {
  const origins: string[] = [];
  for (const raw of value.split(',')) {
    const entry = raw.trim();
    if (entry === '') continue;
    if (!/^https?:\/\//.test(entry) || !URL.canParse(entry)) return null;
    const url = new URL(entry);
    if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) return null;
    origins.push(url.origin);
  }
  return origins;
}
/**
 * Secret variables that also accept `<NAME>_FILE` (HO-8), without prefix. Their `_FILE` names are
 * read by `readSecretEnv`, not by the schema.
 */
export const SECRET_ENV_NAMES = [
  'MASTER_KEY',
  'OIDC_CLIENT_SECRET',
  'METRICS_TOKEN',
  'OWNER_PASSWORD',
  'SETUP_TOKEN',
] as const;

/** The runner build; installations that still carry only the file of the old name keep it. */
function defaultRunnerDist(): string {
  const current = 'apps/runner/dist/runlane-runner.mjs';
  const legacy = 'apps/runner/dist/werkbank-runner.mjs';
  return !existsSync(resolve(ROOT, current)) && existsSync(resolve(ROOT, legacy))
    ? legacy
    : current;
}

export interface Config {
  graphEnabled?: boolean;
  oidc?: {
    issuer: string;
    client: string;
    secret: string;
    owner: string;
    required: boolean;
    /** Accepted `acr` values (the provider's answer must be one of them); empty: not checked. */
    acr: string[];
    /** Requested `max_age` in seconds; the ID token's `auth_time` must match it. */
    maxAgeSeconds?: number;
  };
  team: boolean;
  embeddedRunner: boolean;
  runnerPairing: boolean;
  runnerDist: string;
  runnerSetup: string;
  sessionHours: number;
  /** Minutes without activity after which a session ends; 0 = off. */
  sessionIdleMinutes: number;
  metricsToken?: string;
  auditRetentionDays?: number;
  /** Retention framework (HD-1); every period `0` = keep forever. */
  retention: {
    runEventsDays: number;
    cardEventsDays: number;
    runsDays: number;
    /** Days `sent` notification rows are kept (failed and dead: three times); 0 = forever. */
    notificationsDays: number;
    /** Days finished sync runs are kept (resolved conflicts: three times as long); 0 = forever. */
    syncRunsDays: number;
    /** Days the plugin call logs are kept; 0 = forever. */
    pluginCallsDays: number;
    auditExportDir: string | null;
    orphanAttachments: boolean;
    vacuum: boolean;
  };
  port: number;
  host: string;
  publicUrl: string;
  /** Additional trusted browser origins (`RUNLANE_ALLOWED_ORIGINS`), normalised. */
  allowedOrigins: string[];
  /** Which proxies may name the client address; `false`: none. */
  trustProxy: false | string;
  dataDir: string;
  masterKey: string | null;
  /** `RUNLANE_REQUIRE_EXTERNAL_KEY=1`: no key file next to the database. */
  requireExternalKey: boolean;
  /** Daily automatic backup. */
  backupEnabled: boolean;
  backupDir: string;
  /** Program and fixed arguments of the post-backup hook; `null` if none. */
  backupPostCommand: string[] | null;
  backupPostTimeoutSeconds: number;
  logLevel: string;
  owner: { email: string; password: string } | null;
  /** The owner password is still set in the environment (it is only needed for the first start). */
  ownerPasswordSet: boolean;
  setupToken: string | null;
  /** Built web app; served only if it contains an index.html. */
  webDist: string;
  browserEvidenceDir?: string;
  releaseEvidenceDir?: string;
  releaseRequestDir?: string;
  protectedMergeDir?: string;
  releaseWorker?: boolean;
  readyMinFreeMb: number;
  readyMinFreePercent: number;
  tokenMaxDays: number;
  tokenRatePerMinute: number;
  workerTokenTtlMinutes: number;
  shutdownTimeoutSeconds: number;
  /** Days a run may wait for an answer or a decision; 0 = never expires. */
  parkedDays: number;
  retryMaxAttempts: number;
  retryBaseSeconds: number;
  runnerGraceMin: number;
  /** Notification retries after the first attempt and the first delay in seconds (HA-4). */
  notifyMaxAttempts: number;
  notifyRetryBaseSeconds: number;
  /** Sync runs that may run at the same time (SY-3a). */
  syncMaxParallel: number;
  /** Seconds between change checks of the sync sources; 0 = off. */
  syncProbeSeconds: number;
  /** Issue mirroring on the sync engine (SY-6); off = the old service. */
  issueSyncEngine: boolean;
  /** Attempts per outgoing sync change before it is a dead letter (SY-3b). */
  syncPushMaxAttempts: number;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const names = Object.keys(envSchema.shape).map((key) => key.slice(ENV_PREFIX.length));
  // Secrets may come from `<NAME>_FILE`; the value is placed under the preferred name.
  const resolved = { ...env };
  for (const name of SECRET_ENV_NAMES) {
    const value = readSecretEnv(env, name);
    if (value !== undefined) resolved[ENV_PREFIX + name] = value;
  }
  const parsed = envSchema.safeParse(aliasEnv(resolved, names));
  if (!parsed.success) {
    throw new Error(`Ungültige Konfiguration:\n${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  if (
    e.RUNLANE_TEAM === '1' &&
    (e.RUNLANE_EMBEDDED_RUNNER === '1' ||
      !e.RUNLANE_PUBLIC_URL?.startsWith('https://') ||
      new URL(e.RUNLANE_PUBLIC_URL).origin !== e.RUNLANE_PUBLIC_URL.replace(/\/$/, ''))
  ) {
    throw new Error('Das Teamprofil erfordert eine HTTPS-Adresse und getrennte Runner.');
  }
  const port = e.RUNLANE_PORT ?? DEFAULT_PORT;
  const email = e.RUNLANE_OWNER_EMAIL;
  let oidc: Config['oidc'];
  const {
    RUNLANE_OIDC_ISSUER: issuer,
    RUNLANE_OIDC_CLIENT_ID: client,
    RUNLANE_OIDC_CLIENT_SECRET: secret,
    RUNLANE_OIDC_OWNER_SUB: owner,
    RUNLANE_OIDC_MFA_ACR: singleAcr,
    RUNLANE_OIDC_ACR_VALUES: acrValues,
    RUNLANE_OIDC_MFA_MAX_AGE_SECONDS: mfaMaxAge,
    RUNLANE_OIDC_MAX_AGE: sessionMaxAge,
  } = e;
  const acr = [
    ...new Set(
      [singleAcr, ...(acrValues?.split(',') ?? [])]
        .map((v) => v?.trim())
        .filter((v): v is string => !!v),
    ),
  ];
  const required = e.RUNLANE_OIDC_REQUIRED === '1';
  if ((required || mfaMaxAge !== undefined) && !acr.length)
    throw new Error('Verbindliche OIDC-Anmeldung erfordert RUNLANE_OIDC_MFA_ACR.');
  if (issuer || client || secret || owner || required || acr.length || sessionMaxAge) {
    if (
      !issuer ||
      !client ||
      !secret ||
      !owner ||
      !e.RUNLANE_PUBLIC_URL?.startsWith('https://') ||
      new URL(e.RUNLANE_PUBLIC_URL).origin !== e.RUNLANE_PUBLIC_URL.replace(/\/$/, '') ||
      new URL(issuer).search ||
      new URL(issuer).hash
    )
      throw new Error(
        'OIDC erfordert HTTPS, eine öffentliche Origin, Issuer, Client-ID, Secret und Besitzer-Subjekt.',
      );
    // Both settings limit the age of the sign-in; the stricter one wins. An `acr` policy
    // implies 900 seconds unless a value is set.
    const ages = [mfaMaxAge ?? (acr.length ? 900 : undefined), sessionMaxAge].filter(
      (v): v is number => v !== undefined,
    );
    oidc = {
      issuer,
      client,
      secret,
      owner,
      required,
      acr,
      ...(ages.length ? { maxAgeSeconds: Math.min(...ages) } : {}),
    };
  }
  const password = e.RUNLANE_OWNER_PASSWORD;
  const requireExternalKey = e.RUNLANE_REQUIRE_EXTERNAL_KEY === '1';
  if (requireExternalKey && !e.RUNLANE_MASTER_KEY) {
    throw new Error(
      'RUNLANE_REQUIRE_EXTERNAL_KEY=1 verlangt RUNLANE_MASTER_KEY oder RUNLANE_MASTER_KEY_FILE.',
    );
  }
  const dataDir = resolve(ROOT, e.RUNLANE_DATA ?? 'data');
  const publicUrl = (e.RUNLANE_PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, '');
  const publicOrigin = new URL(publicUrl);
  return {
    graphEnabled:
      e.RUNLANE_GRAPH_ENABLED === '1' &&
      (publicOrigin.protocol === 'https:' ||
        (publicOrigin.protocol === 'http:' && publicOrigin.hostname === 'localhost')) &&
      publicOrigin.origin === publicUrl,
    oidc,
    team: e.RUNLANE_TEAM === '1',
    embeddedRunner: e.RUNLANE_EMBEDDED_RUNNER === '1',
    runnerPairing: e.RUNLANE_RUNNER_PAIRING !== '0',
    runnerDist: resolve(ROOT, e.RUNLANE_RUNNER_DIST ?? defaultRunnerDist()),
    runnerSetup: resolve(ROOT, e.RUNLANE_RUNNER_SETUP ?? 'deploy/enterprise/runner-account.sh'),
    sessionHours: e.RUNLANE_SESSION_HOURS ?? 12,
    sessionIdleMinutes: e.RUNLANE_SESSION_IDLE_MINUTES ?? 480,
    metricsToken: e.RUNLANE_METRICS_TOKEN,
    auditRetentionDays: e.RUNLANE_AUDIT_RETENTION_DAYS,
    retention: {
      runEventsDays: e.RUNLANE_RETENTION_RUN_EVENTS_DAYS ?? 0,
      cardEventsDays: e.RUNLANE_RETENTION_CARD_EVENTS_DAYS ?? 0,
      runsDays: e.RUNLANE_RETENTION_RUNS_DAYS ?? 0,
      notificationsDays: e.RUNLANE_RETENTION_NOTIFICATIONS_DAYS ?? 30,
      syncRunsDays: e.RUNLANE_RETENTION_SYNC_RUNS_DAYS ?? 30,
      pluginCallsDays: e.RUNLANE_RETENTION_PLUGIN_CALLS_DAYS ?? 30,
      auditExportDir: e.RUNLANE_AUDIT_EXPORT_BEFORE_DELETE_DIR
        ? resolve(ROOT, e.RUNLANE_AUDIT_EXPORT_BEFORE_DELETE_DIR)
        : null,
      orphanAttachments: e.RUNLANE_RETENTION_ORPHAN_ATTACHMENTS === '1',
      vacuum: e.RUNLANE_RETENTION_VACUUM === '1',
    },
    port,
    trustProxy: e.RUNLANE_TRUST_PROXY ?? false,
    host: e.RUNLANE_HOST ?? '127.0.0.1',
    publicUrl,
    allowedOrigins: parseOrigins(e.RUNLANE_ALLOWED_ORIGINS ?? '') ?? [],
    dataDir,
    masterKey: e.RUNLANE_MASTER_KEY ?? null,
    requireExternalKey,
    backupEnabled: e.RUNLANE_BACKUP !== '0',
    backupPostCommand: e.RUNLANE_BACKUP_POST_COMMAND?.trim()
      ? e.RUNLANE_BACKUP_POST_COMMAND.trim().split(/\s+/)
      : null,
    backupPostTimeoutSeconds: e.RUNLANE_BACKUP_POST_TIMEOUT_SECONDS ?? 60,
    backupDir: e.RUNLANE_BACKUP_DIR
      ? resolve(ROOT, e.RUNLANE_BACKUP_DIR)
      : join(dataDir, 'backups'),
    logLevel: e.RUNLANE_LOG_LEVEL ?? 'info',
    owner: email && password ? { email, password } : null,
    ownerPasswordSet: password !== undefined,
    setupToken: e.RUNLANE_SETUP_TOKEN ?? null,
    ...(e.RUNLANE_BROWSER_EVIDENCE
      ? { browserEvidenceDir: resolve(ROOT, e.RUNLANE_BROWSER_EVIDENCE) }
      : {}),
    ...(e.RUNLANE_RELEASE_EVIDENCE_DIR
      ? { releaseEvidenceDir: resolve(ROOT, e.RUNLANE_RELEASE_EVIDENCE_DIR) }
      : {}),
    ...(e.RUNLANE_RELEASE_REQUEST_DIR
      ? { releaseRequestDir: resolve(ROOT, e.RUNLANE_RELEASE_REQUEST_DIR) }
      : {}),
    ...(e.RUNLANE_PROTECTED_MERGE_DIR
      ? { protectedMergeDir: resolve(ROOT, e.RUNLANE_PROTECTED_MERGE_DIR) }
      : {}),
    ...(e.RUNLANE_RELEASE_WORKER === '1' ? { releaseWorker: true } : {}),
    webDist: resolve(ROOT, e.RUNLANE_WEB_DIST ?? 'apps/web/dist'),
    readyMinFreeMb: e.RUNLANE_READY_MIN_FREE_MB ?? 500,
    readyMinFreePercent: e.RUNLANE_READY_MIN_FREE_PERCENT ?? 5,
    tokenMaxDays: e.RUNLANE_TOKEN_MAX_DAYS ?? 365,
    tokenRatePerMinute: e.RUNLANE_TOKEN_RATE_PER_MINUTE ?? 600,
    workerTokenTtlMinutes: e.RUNLANE_WORKER_TOKEN_TTL_MINUTES ?? 30,
    shutdownTimeoutSeconds: e.RUNLANE_SHUTDOWN_TIMEOUT_SECONDS ?? 25,
    parkedDays: e.RUNLANE_PARKED_DAYS ?? 14,
    retryMaxAttempts: e.RUNLANE_RETRY_MAX_ATTEMPTS ?? 3,
    retryBaseSeconds: e.RUNLANE_RETRY_BASE_SECONDS ?? 30,
    runnerGraceMin: e.RUNLANE_RUNNER_GRACE_MIN ?? 30,
    syncMaxParallel: e.RUNLANE_SYNC_MAX_PARALLEL ?? 2,
    syncProbeSeconds: e.RUNLANE_SYNC_PROBE_SECONDS ?? 10,
    issueSyncEngine: e.RUNLANE_ISSUE_SYNC_ENGINE !== '0',
    syncPushMaxAttempts: e.RUNLANE_SYNC_PUSH_MAX_ATTEMPTS ?? 5,
    notifyMaxAttempts: e.RUNLANE_NOTIFY_MAX_ATTEMPTS ?? 5,
    notifyRetryBaseSeconds: e.RUNLANE_NOTIFY_RETRY_BASE_SECONDS ?? 30,
  };
}
