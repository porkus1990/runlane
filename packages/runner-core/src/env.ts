/** Environment variables handed to child processes. */

/** Secrets with this prefix are for the runner's own git commands and never reach the agent. */
export const RUNNER_SECRET_PREFIX = 'RUNLANE_GIT_';
/** Prefix of the Werkbank era; the server still sends both and an older runner only knows this one. */
export const LEGACY_RUNNER_SECRET_PREFIX = 'WERKBANK_GIT_';

/** Comes with the secrets of a run but is an address, not a secret (D-290). */
export const PUBLIC_RUN_VALUES: ReadonlySet<string> = new Set([
  'RUNLANE_GIT_BASE_URL',
  'WERKBANK_GIT_BASE_URL',
]);

/** A git secret of a run (`TOKEN`, `BASE_URL`): the new name first, then the old one (HR-2). */
export function gitSecret(
  secrets: Record<string, string | undefined>,
  name: 'TOKEN' | 'BASE_URL',
): string | undefined {
  return secrets[RUNNER_SECRET_PREFIX + name] ?? secrets[LEGACY_RUNNER_SECRET_PREFIX + name];
}

/** Secrets of a run as the server sends them: both names, so older runners keep working. */
export function gitSecrets(token: string, baseUrl?: string): Record<string, string> {
  return {
    [RUNNER_SECRET_PREFIX + 'TOKEN']: token,
    [LEGACY_RUNNER_SECRET_PREFIX + 'TOKEN']: token,
    ...(baseUrl
      ? {
          [RUNNER_SECRET_PREFIX + 'BASE_URL']: baseUrl,
          [LEGACY_RUNNER_SECRET_PREFIX + 'BASE_URL']: baseUrl,
        }
      : {}),
  };
}

/**
 * Never inherited by agents: Runlane configuration (`RUNLANE_*` and the deprecated `WERKBANK_*`) (includes the master key of the embedded
 * runner) and credentials that would allow pushing (PLAN 7.5).
 */
const BLOCKED =
  /^(WERKBANK_|RUNLANE_|GH_TOKEN$|GITHUB_TOKEN$|GH_ENTERPRISE_TOKEN$|GITLAB_TOKEN$|GIT_)/;
const NO_SHELL_BASE =
  /^(PATH|HOME|USER|LOGNAME|TMPDIR|TEMP|TMP|LANG|LC_[A-Z_]+|TERM|SystemRoot|USERPROFILE|APPDATA|LOCALAPPDATA|CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN)$/;

export function agentEnv(
  base: Record<string, string | undefined>,
  secrets: Record<string, string> = {},
  noShell = false,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined && !BLOCKED.test(key) && (!noShell || NO_SHELL_BASE.test(key))) {
      env[key] = value;
    }
  }
  for (const [key, value] of Object.entries(secrets)) {
    if (!key.startsWith(RUNNER_SECRET_PREFIX) && !key.startsWith(LEGACY_RUNNER_SECRET_PREFIX)) {
      env[key] = value;
    }
  }
  return env;
}
