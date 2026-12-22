/** Environment variables handed to child processes. */

/** Secrets with this prefix are for the runner's own git commands and never reach the agent. */
export const RUNNER_SECRET_PREFIX = 'WERKBANK_GIT_';

/** Comes with the secrets of a run but is an address, not a secret (D-290). */
export const PUBLIC_RUN_VALUES: ReadonlySet<string> = new Set(['WERKBANK_GIT_BASE_URL']);

/**
 * Never inherited by agents: Werkbank configuration (includes the master key of the embedded
 * runner) and credentials that would allow pushing (PLAN 7.5).
 */
const BLOCKED = /^(WERKBANK_|GH_TOKEN$|GITHUB_TOKEN$|GH_ENTERPRISE_TOKEN$|GITLAB_TOKEN$|GIT_)/;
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
    if (!key.startsWith(RUNNER_SECRET_PREFIX)) env[key] = value;
  }
  return env;
}
