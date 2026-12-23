/**
 * Terminals a run can be visible in (PLAN 6.3, AP 5.1): herdr and tmux. A host opens one window,
 * runs a command in it and lets the runner read, type and close it.
 *
 * Commands checked with `--help` of herdr 0.9.5 and tmux 3.2a, behaviour in spike S-3.
 */
import { execFileSync } from 'node:child_process';
import { readEnv } from '../env-alias.ts';
import { agentEnv } from '../env.ts';
import { exec } from '../process.ts';

export interface TerminalWindow {
  /** For people: where the run is visible. */
  location: string;
  /** Command that brings the window up. */
  openCommand: string;
  /** Visible text, to recognise dialogs; empty if it cannot be read. */
  screen(): Promise<string>;
  /** Types the text (also several lines) and presses Enter. */
  send(text: string): Promise<void>;
  /** Single keys and size; only the web terminal's own pseudo terminal has them. */
  write?(data: string): void;
  resize?(cols: number, rows: number): void;
  alive(): Promise<boolean>;
  close(): Promise<void>;
  /** For the `exit` handler of the runner process. */
  closeSync(): void;
}

export interface OpenOptions {
  cwd: string;
  label: string;
  /** Unique per run, safe as a tmux session name. */
  id: string;
  argv: string[];
}

export interface TerminalHost {
  available(): Promise<boolean>;
  open(options: OpenOptions): Promise<TerminalWindow>;
}

export type TerminalKind = 'herdr' | 'tmux';

const TIMEOUT_MS = 10_000;
/** Pause between pasting and Enter, so that the program has taken in the paste. */
const PASTE_MS = 300;

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** POSIX shell quoting. */
export function quote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

async function call(program: string, args: string[]): Promise<string> {
  // No Runlane secrets: a tmux server started by this call keeps the environment.
  const result = await exec(program, args, {
    env: agentEnv(process.env),
    timeoutMs: TIMEOUT_MS,
  });
  if (result.code !== 0) {
    throw new Error(`${program} ${args[0]}: ${(result.stderr || result.stdout).trim()}`);
  }
  return result.stdout;
}

const succeeds = (program: string, args: string[]) =>
  call(program, args).then(
    () => true,
    () => false,
  );

const ignore = () => {};

export function herdrHost(program = 'herdr'): TerminalHost {
  return {
    // Fails if no herdr server is running; one is never started from here.
    available: () => succeeds(program, ['workspace', 'list']),

    async open({ cwd, label, argv }) {
      const created = JSON.parse(
        await call(program, ['workspace', 'create', '--cwd', cwd, '--label', label, '--no-focus']),
      ) as { result: { workspace: { workspace_id: string }; root_pane: { pane_id: string } } };
      const workspace = created.result.workspace.workspace_id;
      const pane = created.result.root_pane.pane_id;
      const closeArgs = ['workspace', 'close', workspace];
      const close = () => call(program, closeArgs).then(ignore, ignore);
      try {
        await call(program, ['pane', 'run', pane, argv.map(quote).join(' ')]);
      } catch (error) {
        await close();
        throw error;
      }
      return {
        location: `herdr-Workspace „${label}“ (${workspace}, Pane ${pane})`,
        openCommand: `herdr workspace focus ${workspace}`,
        screen: () => call(program, ['pane', 'read', pane, '--source', 'visible']).catch(() => ''),
        async send(text) {
          // Bracketed paste markers: line breaks stay part of one input.
          await call(program, ['pane', 'send-text', pane, `\x1b[200~${text}\x1b[201~`]);
          await pause(PASTE_MS);
          await call(program, ['pane', 'send-keys', pane, 'enter']);
        },
        alive: () => succeeds(program, ['pane', 'get', pane]),
        close,
        closeSync() {
          try {
            execFileSync(program, closeArgs, { stdio: 'ignore', timeout: TIMEOUT_MS });
          } catch {
            // already gone
          }
        },
      };
    },
  };
}

/** Its own tmux server (`-L`), so the user's sessions are not touched. */
export function tmuxHost(
  socket = readEnv(process.env, 'TMUX_SOCKET') ?? 'runlane',
  program = 'tmux',
): TerminalHost {
  const tmux = (...args: string[]) => call(program, ['-L', socket, ...args]);
  return {
    available: () => succeeds(program, ['-V']),

    async open({ cwd, label, id, argv }) {
      const session = `wb-${id.replace(/[^\w-]/g, '-')}`;
      // `=` matches the name exactly; the trailing `:` makes it a pane target.
      const target = `=${session}:`;
      // The command is the start argument: keys sent right away would be lost (S-3).
      await tmux(
        'new-session',
        '-d',
        '-s',
        session,
        '-n',
        label,
        '-c',
        cwd,
        '-x',
        '200',
        '-y',
        '50',
        argv.map(quote).join(' '),
      );
      const closeArgs = ['-L', socket, 'kill-session', '-t', `=${session}`];
      return {
        location: `tmux-Session „${session}“ (${label})`,
        openCommand: `tmux -L ${socket} attach -t ${session}`,
        screen: () => tmux('capture-pane', '-p', '-t', target).catch(() => ''),
        async send(text) {
          await tmux('set-buffer', '-b', session, '--', text);
          // `-p`: bracketed paste, `-d`: delete the buffer afterwards.
          await tmux('paste-buffer', '-p', '-d', '-b', session, '-t', target);
          await pause(PASTE_MS);
          await tmux('send-keys', '-t', target, 'Enter');
        },
        alive: () => succeeds(program, ['-L', socket, 'has-session', '-t', `=${session}`]),
        close: () => call(program, closeArgs).then(ignore, ignore),
        closeSync() {
          try {
            execFileSync(program, closeArgs, { stdio: 'ignore', timeout: TIMEOUT_MS });
          } catch {
            // already gone
          }
        },
      };
    },
  };
}

export function terminalHost(kind: TerminalKind): TerminalHost {
  return kind === 'herdr' ? herdrHost() : tmuxHost();
}
