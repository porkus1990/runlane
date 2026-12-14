/**
 * The web terminal's host (AP 5.2): the CLI runs in a pseudo terminal of the runner itself. Only the
 * launcher of the run is started in it, never a shell.
 *
 * node-pty comes as `@lydell/node-pty` (prebuilt binaries, no compiler needed), an optional
 * dependency; without it runs stay headless.
 */
import type * as NodePty from '@lydell/node-pty';
import { agentEnv } from '../env.ts';
import type { TerminalHost } from './hosts.ts';

export type PtyModule = Pick<typeof NodePty, 'spawn'>;

export async function loadPty(): Promise<PtyModule | null> {
  try {
    const module = (await import('@lydell/node-pty')) as PtyModule & { default?: PtyModule };
    return module.default ?? module;
  } catch {
    return null;
  }
}

export const WEB_TERMINAL_LOCATION = 'Web-Terminal';
const SIZE = { cols: 100, rows: 30 };
const SCREEN_CHARS = 8_000;
const PASTE_MS = 300;
const CLOSE_GRACE_MS = 6_000;

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Text without escape sequences, to recognise dialogs; cursor movements become spaces. */
function visible(data: string): string {
  return (
    data
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b\[[\d;]*[CGHf]/g, ' ')
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[ -/]*[0-~])/g, '')
  );
}

export function ptyHost(pty: PtyModule, output: (data: string) => void): TerminalHost {
  return {
    available: async () => true,

    async open({ cwd, argv }) {
      const child = pty.spawn(argv[0]!, argv.slice(1), {
        name: 'xterm-256color',
        ...SIZE,
        cwd,
        // The launcher replaces this with the environment of the run.
        env: { ...agentEnv(process.env), TERM: 'xterm-256color', COLORTERM: 'truecolor' },
      });
      let tail = '';
      let running = true;
      const exited = new Promise<void>((done) =>
        child.onExit(() => {
          running = false;
          done();
        }),
      );
      child.onData((data) => {
        tail = (tail + data).slice(-SCREEN_CHARS);
        output(data);
      });
      const write = (data: string) => {
        if (running) child.write(data);
      };
      const kill = () => {
        if (!running) return;
        try {
          // The child leads its own session: take the whole group.
          if (process.platform === 'win32') child.kill();
          else process.kill(-child.pid, 'SIGKILL');
        } catch {
          // already gone
        }
      };
      return {
        location: WEB_TERMINAL_LOCATION,
        openCommand: '',
        screen: async () => visible(tail),
        async send(text) {
          write(`\x1b[200~${text}\x1b[201~`);
          await pause(PASTE_MS);
          write('\r');
        },
        write,
        resize(cols, rows) {
          if (running) child.resize(cols, rows);
        },
        alive: async () => running,
        async close() {
          if (!running) return;
          // SIGHUP: the launcher ends the CLI first.
          child.kill();
          await Promise.race([exited, pause(CLOSE_GRACE_MS)]);
          kill();
        },
        closeSync: kill,
      };
    },
  };
}
