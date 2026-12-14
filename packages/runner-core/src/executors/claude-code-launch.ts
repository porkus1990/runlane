/**
 * Runs inside the herdr pane or tmux window and starts Claude Code there. The window belongs to the
 * terminal server, so its environment is not the one of the run: the environment (with all locks)
 * comes from the spec file and replaces it completely. The spec holds secrets and is deleted at once.
 *
 * Also ends Claude Code when the runner stops it or is gone.
 */
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, rmSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export interface LaunchSpec {
  command: string;
  args: string[];
  env: Record<string, string>;
  /** JSON lines of the run, shared with the hooks. */
  eventsFile: string;
  runnerPid: number;
}

const KILL_AFTER_MS = 5_000;

export function runLaunch(specFile: string): void {
  const spec = JSON.parse(readFileSync(specFile, 'utf8')) as LaunchSpec;
  rmSync(specFile, { force: true });
  const report = (event: Record<string, unknown>) => {
    try {
      appendFileSync(spec.eventsFile, `${JSON.stringify(event)}\n`);
    } catch {
      // the run is over and its folder is gone
    }
  };

  const env = { ...spec.env };
  delete env.TMUX;
  delete env.TMUX_PANE;
  // The terminal describes itself, not the runner.
  for (const key of ['TERM', 'COLORTERM']) {
    const value = process.env[key];
    if (value) env[key] = value;
  }

  const child = spawn(spec.command, spec.args, { env, stdio: 'inherit' });
  report({ hook_event_name: 'Launch', pid: process.pid });

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    child.kill('SIGTERM');
    setTimeout(() => child.kill('SIGKILL'), KILL_AFTER_MS).unref();
  };
  // Ctrl+C in the terminal is meant for Claude Code, which gets the signal too.
  process.on('SIGINT', () => {});
  process.on('SIGTERM', stop);
  // The window was closed.
  let hangup = false;
  process.on('SIGHUP', () => {
    hangup = true;
    stop();
  });
  setInterval(() => {
    try {
      process.kill(spec.runnerPid, 0);
    } catch {
      stop();
    }
  }, 1_000).unref();

  child.on('error', (error) => {
    report({ hook_event_name: 'Exit', code: null, error: error.message });
    process.exit(1);
  });
  child.on('exit', (code) => {
    report({ hook_event_name: 'Exit', code, hangup });
    process.exit(code ?? 0);
  });
}

// In the single-file build `bin.ts` calls it; there this module shares its URL with the runner.
if (
  import.meta.url.endsWith('/claude-code-launch.ts') &&
  !!process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  runLaunch(process.argv[2]!);
}
