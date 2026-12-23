/**
 * Hook after a successful automatic backup (HD-3): copies it to an external place. Started without
 * a shell, with a time limit. Output and paths never reach the log; only the program name and the
 * outcome do.
 */
import { execFile } from 'node:child_process';
import { basename } from 'node:path';

export type PostCommandOutcome = 'ok' | 'failed' | 'timeout';

export interface PostCommandOptions {
  /** Program and fixed arguments; the backup path is appended. */
  command: string[];
  path: string;
  timeoutSeconds: number;
}

export function runPostCommand({
  command,
  path,
  timeoutSeconds,
}: PostCommandOptions): Promise<{ outcome: PostCommandOutcome; program: string }> {
  const [program, ...args] = command;
  const name = basename(program ?? '');
  return new Promise((resolve) => {
    if (!program) return resolve({ outcome: 'failed', program: name });
    execFile(
      program,
      [...args, path],
      { timeout: timeoutSeconds * 1000, killSignal: 'SIGKILL', shell: false, windowsHide: true },
      (error) => {
        if (!error) return resolve({ outcome: 'ok', program: name });
        const killed = (error as { killed?: boolean }).killed === true;
        resolve({ outcome: killed ? 'timeout' : 'failed', program: name });
      },
    );
  });
}
