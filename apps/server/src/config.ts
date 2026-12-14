import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { DEFAULT_PORT, passwordSchema } from '@werkbank/shared';

/** Repository root; relative paths in the configuration start here. */
export const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

const envSchema = z.object({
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
});

export interface Config {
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
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Ungültige Konfiguration:\n${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  const port = e.WERKBANK_PORT ?? DEFAULT_PORT;
  const email = e.WERKBANK_OWNER_EMAIL;
  const password = e.WERKBANK_OWNER_PASSWORD;
  const dataDir = resolve(ROOT, e.WERKBANK_DATA ?? 'data');
  return {
    port,
    trustProxy: e.WERKBANK_TRUST_PROXY ?? false,
    host: e.WERKBANK_HOST ?? '127.0.0.1',
    publicUrl: (e.WERKBANK_PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, ''),
    dataDir,
    masterKey: e.WERKBANK_MASTER_KEY ?? null,
    backupEnabled: e.WERKBANK_BACKUP !== '0',
    backupDir: e.WERKBANK_BACKUP_DIR
      ? resolve(ROOT, e.WERKBANK_BACKUP_DIR)
      : join(dataDir, 'backups'),
    logLevel: e.WERKBANK_LOG_LEVEL ?? 'info',
    owner: email && password ? { email, password } : null,
    setupToken: e.WERKBANK_SETUP_TOKEN ?? null,
    webDist: resolve(ROOT, e.WERKBANK_WEB_DIST ?? 'apps/web/dist'),
  };
}
