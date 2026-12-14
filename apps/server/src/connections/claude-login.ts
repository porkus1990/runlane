import { execFile } from 'node:child_process';
export function claudeState(raw: string) {
  try {
    const result: unknown = JSON.parse(raw);
    if (
      result &&
      typeof result === 'object' &&
      'loggedIn' in result &&
      typeof result.loggedIn === 'boolean'
    )
      return result.loggedIn ? 'connected' : 'signedOut';
  } catch {
    /* No raw CLI output is sent to clients. */
  }
  return 'unknown';
}
export function claudeLogin() {
  return new Promise<ReturnType<typeof claudeState>>((resolve) => {
    execFile(
      'claude',
      ['auth', 'status', '--json'],
      { timeout: 5000, maxBuffer: 16384 },
      (_error, stdout) => resolve(claudeState(stdout)),
    );
  });
}
