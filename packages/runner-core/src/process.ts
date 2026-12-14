/** Runs a child process to the end; kills its whole process group on abort or timeout. */
import { spawn } from 'node:child_process';

export interface ExecOptions {
  cwd?: string;
  env: Record<string, string | undefined>;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

const MAX_OUTPUT = 64 * 1024;

export function exec(
  command: string,
  args: string[],
  options: ExecOptions & { shell?: boolean },
): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    options.signal?.throwIfAborted();
    const posix = process.platform !== 'win32';
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      shell: options.shell ?? false,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: posix,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d) => (stdout = (stdout + d).slice(-MAX_OUTPUT)));
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr = (stderr + d).slice(-MAX_OUTPUT)));

    let stopped: string | null = null;
    const kill = (reason: string) => {
      stopped = reason;
      try {
        if (posix && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch {
        // already gone
      }
    };
    const onAbort = () => kill('abgebrochen');
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = options.timeoutMs
      ? setTimeout(() => kill('Zeitlimit überschritten'), options.timeoutMs)
      : null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
    };
    child.on('error', (error) => {
      cleanup();
      reject(error);
    });
    child.on('close', (code) => {
      cleanup();
      if (stopped) reject(new Error(stopped));
      else resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}
