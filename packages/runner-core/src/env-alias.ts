/**
 * Environment variable names (DECISIONS E-01): `RUNLANE_<X>` is preferred, `WERKBANK_<X>` stays a
 * deprecated alias. When both are set the new name wins. Using an old name is reported once per
 * name, through the logger as soon as one is attached (before that the warnings are buffered).
 *
 * Callers pass the name WITHOUT prefix, e.g. `readEnv(process.env, 'PORT')`. An empty value counts as
 * unset, because Compose files pass unset variables as empty strings.
 */

import { readFileSync, statSync } from 'node:fs';

export const ENV_PREFIX = 'RUNLANE_';
export const LEGACY_ENV_PREFIX = 'WERKBANK_';

export interface EnvWarningLog {
  warn(message: string): void;
}

const state: { log: EnvWarningLog | null; seen: Set<string>; pending: string[] } = {
  log: null,
  seen: new Set(),
  pending: [],
};

function warnOnce(legacy: string, preferred: string): void {
  if (state.seen.has(legacy)) return;
  state.seen.add(legacy);
  const message = `Die Umgebungsvariable ${legacy} ist veraltet. Bitte ${preferred} verwenden.`;
  if (state.log) state.log.warn(message);
  else state.pending.push(message);
}

/** Sends buffered warnings to `log` and uses it for all later ones. */
export function attachEnvLogger(log: EnvWarningLog): void {
  state.log = log;
  for (const message of state.pending.splice(0)) log.warn(message);
}

/** Forgets logger, buffer and the "already warned" memory. For tests. */
export function resetEnvAliasState(): void {
  state.log = null;
  state.seen.clear();
  state.pending.length = 0;
}

/** Value of `RUNLANE_<name>`, else of `WERKBANK_<name>`; `undefined` if neither is set. */
export function readEnv(env: Record<string, string | undefined>, name: string): string | undefined {
  const preferred = ENV_PREFIX + name;
  const legacy = LEGACY_ENV_PREFIX + name;
  const old = env[legacy];
  // Reported whenever the old name is present, also when the new one shadows it.
  if (old) warnOnce(legacy, preferred);
  return env[preferred] || old || undefined;
}

/**
 * Resolves several names at once and returns them under their new names, ready for a schema:
 * `aliasEnv(env, ['PORT'])` gives `{ RUNLANE_PORT: ... }`.
 */
export function aliasEnv(
  env: Record<string, string | undefined>,
  names: readonly string[],
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const name of names) out[ENV_PREFIX + name] = readEnv(env, name);
  return out;
}

/** Largest secret file that is read (HO-8). */
export const SECRET_FILE_MAX_BYTES = 64 * 1024;

/** Reports a startup warning once per message: buffered until a logger is attached. */
export function warnEnv(message: string): void {
  if (state.seen.has(message)) return;
  state.seen.add(message);
  if (state.log) state.log.warn(message);
  else state.pending.push(message);
}

/**
 * Value of a secret variable, either directly (`RUNLANE_<name>`) or from a file
 * (`RUNLANE_<name>_FILE`, the Docker/Kubernetes secrets convention). Both set is an error, as is
 * a missing, unreadable, empty or oversized file or one that is not a regular file. The file
 * content is read as UTF-8 with the trailing line break removed. Rights for group or others on the
 * file produce a warning. Messages never contain the secret.
 */
export function readSecretEnv(
  env: Record<string, string | undefined>,
  name: string,
): string | undefined {
  const direct = readEnv(env, name);
  const file = readEnv(env, `${name}_FILE`);
  if (file === undefined) return direct;
  if (direct !== undefined) {
    throw new Error(
      `${ENV_PREFIX}${name} und ${ENV_PREFIX}${name}_FILE sind beide gesetzt. Bitte nur eines von beiden verwenden.`,
    );
  }
  const label = `${ENV_PREFIX}${name}_FILE`;
  let size: number;
  try {
    const info = statSync(file);
    if (!info.isFile()) throw new Error('keine normale Datei');
    size = info.size;
    if (size > SECRET_FILE_MAX_BYTES) {
      throw new Error(`größer als ${SECRET_FILE_MAX_BYTES / 1024} KiB`);
    }
    if (process.platform !== 'win32' && (info.mode & 0o077) !== 0) {
      warnEnv(
        `Die Datei aus ${label} ist für Gruppe oder andere lesbar. Rechte auf 0400 oder 0600 setzen.`,
      );
    }
  } catch (error) {
    const reason =
      error instanceof Error && !('code' in error) ? error.message : 'nicht lesbar oder fehlt';
    throw new Error(`${label}: Die Datei ${file} ist unbrauchbar (${reason}).`, { cause: error });
  }
  let content: string;
  try {
    content = readFileSync(file, 'utf8').replace(/\r?\n$/, '');
  } catch {
    throw new Error(`${label}: Die Datei ${file} ist unbrauchbar (nicht lesbar).`);
  }
  if (content === '') throw new Error(`${label}: Die Datei ${file} ist leer.`);
  return content;
}
