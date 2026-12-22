import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { DEFAULT_PORT, passwordSchema } from '@werkbank/shared';

/** Repository root; relative paths in the configuration start here. */
export const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

const envSchema = z.object({
  WERKBANK_GRAPH_ENABLED: optional(z.enum(['0', '1'])),
  WERKBANK_OIDC_ISSUER: optional(z.url({ protocol: /^https$/ })),
  WERKBANK_OIDC_CLIENT_ID: optional(z.string().min(1)),
  WERKBANK_OIDC_CLIENT_SECRET: optional(z.string().min(1)),
  WERKBANK_OIDC_OWNER_SUB: optional(z.string().min(1)),
  WERKBANK_OIDC_REQUIRED: optional(z.enum(['0', '1'])),
  WERKBANK_OIDC_MFA_ACR: optional(z.string().regex(/^\S+$/)),
  WERKBANK_OIDC_MFA_MAX_AGE_SECONDS: optional(z.coerce.number().int().positive()),
  WERKBANK_TEAM: optional(z.enum(['0', '1'])),
  WERKBANK_EMBEDDED_RUNNER: optional(z.enum(['0', '1'])),
  WERKBANK_RUNNER_PAIRING: optional(z.enum(['0', '1'])),
  WERKBANK_RUNNER_DIST: optional(z.string()),
  WERKBANK_RUNNER_SETUP: optional(z.string()),
  WERKBANK_SESSION_HOURS: optional(z.coerce.number().int().min(1).max(720)),
  WERKBANK_METRICS_TOKEN: optional(z.string().min(32)),
  WERKBANK_AUDIT_RETENTION_DAYS: optional(z.coerce.number().int().min(1).max(3650)),
  WERKBANK_PORT: optional(z.coerce.number().int().min(0).max(65535)),
  WERKBANK_HOST: optional(z.string()),
  WERKBANK_PUBLIC_URL: optional(z.url()),
  /**
   * Behind a reverse proxy: its addresses or networks, comma separated, or `loopback`,
   * `linklocal`, `uniquelocal`. A mere number of hops is not accepted: Fastify ignores it, because
   * it cannot tell a proxy from a client that reaches the server directly.
   */
  WERKBANK_TRUST_PROXY: optional(
    z
      .string()
      .regex(
        /^(loopback|linklocal|uniquelocal|[0-9A-Fa-f.:]*[.:][0-9A-Fa-f.:]*(\/\d{1,3})?)(\s*,\s*(loopback|linklocal|uniquelocal|[0-9A-Fa-f.:]*[.:][0-9A-Fa-f.:]*(\/\d{1,3})?))*$/,
      ),
  ),
  WERKBANK_DATA: optional(z.string()),
  WERKBANK_MASTER_KEY: optional(z.string()),
  WERKBANK_BACKUP: optional(z.enum(['0', '1'])),
  WERKBANK_BACKUP_DIR: optional(z.string()),
  WERKBANK_LOG_LEVEL: optional(
    z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']),
  ),
  WERKBANK_OWNER_EMAIL: optional(z.email()),
  WERKBANK_OWNER_PASSWORD: optional(passwordSchema),
  /** Fixes the one-time setup token; meant for automated tests. */
  WERKBANK_SETUP_TOKEN: optional(z.string().min(16)),
  WERKBANK_WEB_DIST: optional(z.string()),
  WERKBANK_BROWSER_EVIDENCE: optional(z.string()),
});

export interface Config {
  graphEnabled?: boolean;
  oidc?: {
    issuer: string;
    client: string;
    secret: string;
    owner: string;
    required: boolean;
    acr?: string;
    maxAgeSeconds?: number;
  };
  team: boolean;
  embeddedRunner: boolean;
  runnerPairing: boolean;
  runnerDist: string;
  runnerSetup: string;
  sessionHours: number;
  metricsToken?: string;
  auditRetentionDays?: number;
  port: number;
  host: string;
  publicUrl: string;
  /** Which proxies may name the client address; `false`: none. */
  trustProxy: false | string;
  dataDir: string;
  masterKey: string | null;
  /** Daily automatic backup. */
  backupEnabled: boolean;
  backupDir: string;
  logLevel: string;
  owner: { email: string; password: string } | null;
  setupToken: string | null;
  /** Built web app; served only if it contains an index.html. */
  webDist: string;
  browserEvidenceDir?: string;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Ungültige Konfiguration:\n${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  if (
    e.WERKBANK_TEAM === '1' &&
    (e.WERKBANK_EMBEDDED_RUNNER === '1' ||
      !e.WERKBANK_PUBLIC_URL?.startsWith('https://') ||
      new URL(e.WERKBANK_PUBLIC_URL).origin !== e.WERKBANK_PUBLIC_URL.replace(/\/$/, ''))
  ) {
    throw new Error('Das Teamprofil erfordert eine HTTPS-Adresse und getrennte Runner.');
  }
  const port = e.WERKBANK_PORT ?? DEFAULT_PORT;
  const email = e.WERKBANK_OWNER_EMAIL;
  let oidc: Config['oidc'];
  const {
    WERKBANK_OIDC_ISSUER: issuer,
    WERKBANK_OIDC_CLIENT_ID: client,
    WERKBANK_OIDC_CLIENT_SECRET: secret,
    WERKBANK_OIDC_OWNER_SUB: owner,
    WERKBANK_OIDC_MFA_ACR: acr,
    WERKBANK_OIDC_MFA_MAX_AGE_SECONDS: maxAge,
  } = e;
  const required = e.WERKBANK_OIDC_REQUIRED === '1';
  if ((required || maxAge !== undefined) && !acr)
    throw new Error('Verbindliche OIDC-Anmeldung erfordert WERKBANK_OIDC_MFA_ACR.');
  if (issuer || client || secret || owner || required || acr) {
    if (
      !issuer ||
      !client ||
      !secret ||
      !owner ||
      !e.WERKBANK_PUBLIC_URL?.startsWith('https://') ||
      new URL(e.WERKBANK_PUBLIC_URL).origin !== e.WERKBANK_PUBLIC_URL.replace(/\/$/, '') ||
      new URL(issuer).search ||
      new URL(issuer).hash
    )
      throw new Error(
        'OIDC erfordert HTTPS, eine öffentliche Origin, Issuer, Client-ID, Secret und Besitzer-Subjekt.',
      );
    oidc = {
      issuer,
      client,
      secret,
      owner,
      required,
      acr,
      maxAgeSeconds: acr ? (maxAge ?? 900) : undefined,
    };
  }
  const password = e.WERKBANK_OWNER_PASSWORD;
  const dataDir = resolve(ROOT, e.WERKBANK_DATA ?? 'data');
  const publicUrl = (e.WERKBANK_PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, '');
  const publicOrigin = new URL(publicUrl);
  return {
    graphEnabled:
      e.WERKBANK_GRAPH_ENABLED === '1' &&
      (publicOrigin.protocol === 'https:' ||
        (publicOrigin.protocol === 'http:' && publicOrigin.hostname === 'localhost')) &&
      publicOrigin.origin === publicUrl,
    oidc,
    team: e.WERKBANK_TEAM === '1',
    embeddedRunner: e.WERKBANK_EMBEDDED_RUNNER === '1',
    runnerPairing: e.WERKBANK_RUNNER_PAIRING !== '0',
    runnerDist: resolve(ROOT, e.WERKBANK_RUNNER_DIST ?? 'apps/runner/dist/werkbank-runner.mjs'),
    runnerSetup: resolve(ROOT, e.WERKBANK_RUNNER_SETUP ?? 'deploy/enterprise/runner-account.sh'),
    sessionHours: e.WERKBANK_SESSION_HOURS ?? 12,
    metricsToken: e.WERKBANK_METRICS_TOKEN,
    auditRetentionDays: e.WERKBANK_AUDIT_RETENTION_DAYS,
    port,
    trustProxy: e.WERKBANK_TRUST_PROXY ?? false,
    host: e.WERKBANK_HOST ?? '127.0.0.1',
    publicUrl,
    dataDir,
    masterKey: e.WERKBANK_MASTER_KEY ?? null,
    backupEnabled: e.WERKBANK_BACKUP !== '0',
    backupDir: e.WERKBANK_BACKUP_DIR
      ? resolve(ROOT, e.WERKBANK_BACKUP_DIR)
      : join(dataDir, 'backups'),
    logLevel: e.WERKBANK_LOG_LEVEL ?? 'info',
    owner: email && password ? { email, password } : null,
    setupToken: e.WERKBANK_SETUP_TOKEN ?? null,
    ...(e.WERKBANK_BROWSER_EVIDENCE
      ? { browserEvidenceDir: resolve(ROOT, e.WERKBANK_BROWSER_EVIDENCE) }
      : {}),
    webDist: resolve(ROOT, e.WERKBANK_WEB_DIST ?? 'apps/web/dist'),
  };
}
