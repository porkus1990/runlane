import { execFile } from 'node:child_process';

// codex login status (0.177.3) writes its human-readable status to stderr.
// Never expose raw output or exception details to the browser.
export function loginState(output: string, success: boolean) {
  if (!success) return /^not logged in\b/im.test(output) ? 'signedOut' : 'unknown';
  if (/^logged in using chatgpt\b/im.test(output)) return 'chatgpt';
  if (/^logged in using (?:an? )?api key\b/im.test(output)) return 'apiKey';
  return 'unknown';
}

export function codexLogin() {
  return new Promise<ReturnType<typeof loginState>>((resolve) => {
    execFile(
      'codex',
      ['login', 'status'],
      { timeout: 5000, maxBuffer: 16384 },
      (error, stdout, stderr) => {
        resolve(loginState(stdout + '\n' + stderr, !error));
      },
    );
  });
}
