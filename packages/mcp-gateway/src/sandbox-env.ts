/**
 * The environment of a plugin server (DECISIONS E-06): a short allowlist of harmless variables, a
 * private HOME and TMPDIR, and what the manifest explicitly asked for. Nothing else of the server's
 * environment (keys, tokens, `RUNLANE_*`, proxy credentials, the data directory) reaches a plugin.
 */

/** Taken over from the server if set. */
export const INHERITED_ENV = [
  'PATH',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'NODE_ENV',
  'NODE_NO_WARNINGS',
  // Windows needs these to start any program at all.
  'SystemRoot',
  'PATHEXT',
] as const;

export function pluginEnvironment(
  source: Record<string, string | undefined>,
  requested: Record<string, string>,
  workDir: string | null,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of INHERITED_ENV) {
    const value = source[key];
    // A value that starts with "()" is a shell function, never a setting.
    if (value !== undefined && !value.startsWith('()')) env[key] = value;
  }
  if (workDir) {
    env['HOME'] = workDir;
    env['USERPROFILE'] = workDir;
    env['TMPDIR'] = workDir;
    env['TMP'] = workDir;
    env['TEMP'] = workDir;
  }
  // Explicitly released by the manifest (already resolved), so it may also replace the above.
  return { ...env, ...requested };
}
