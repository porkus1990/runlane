/**
 * Orderly shutdown of `serve` (HO-2), separate from `main.ts` so that it can be tested.
 *
 * Order: stop handing out work, close the runs of the embedded runner and queue them again,
 * stop the embedded runner, end the streams with a closing event and close the HTTP server, write
 * the WAL into the database file, close the database, drop the instance lock. If this takes longer
 * than the limit, or a second signal arrives, the process exits hard with a non-zero code.
 */
import type { FastifyInstance } from 'fastify';
import { runnerHub } from './runners/hub.ts';
import { runService } from './runs/service.ts';

export interface ShutdownDeps {
  app: FastifyInstance;
  /** Stops the embedded runner (cancels its processes); `null` when there is none. */
  embedded: { stop(): Promise<void> } | null;
  /** Checkpoints and closes the database. */
  closeDatabase: () => void;
  /** Drops the instance lock. */
  releaseLock: () => void;
  timeoutMs: number;
  exit: (code: number) => void;
  /** Injectable for tests. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface Shutdown {
  /** Call for every signal; the second call hurries up. */
  (signal: string): Promise<void>;
  readonly done: Promise<void> | null;
}

export function createShutdown(deps: ShutdownDeps): Shutdown {
  const { app, embedded } = deps;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((handle) => clearTimeout(handle as NodeJS.Timeout));
  let running: Promise<void> | null = null;
  let aborted = false;

  const hardExit = (reason: string): void => {
    if (aborted) return;
    aborted = true;
    app.log.fatal(`Beenden abgebrochen (${reason}): Prozess wird hart beendet.`);
    // Cut what is still open (streams, keep-alive) and leave no lock behind.
    app.server.closeAllConnections?.();
    try {
      deps.releaseLock();
    } catch {
      // Nothing left to do.
    }
    deps.exit(1);
  };

  const graceful = async (signal: string): Promise<void> => {
    app.log.info(`Signal ${signal}: Server wird geordnet beendet.`);
    // 1. No new work; runs of the embedded runner end with this process and are queued again.
    const embeddedRunners = runnerHub(app.ctx).beginDrain();
    const interrupted = runService(app.ctx).interruptForShutdown(embeddedRunners);
    if (interrupted > 0) {
      app.log.info(`${interrupted} laufende Läufe unterbrochen und neu eingestellt.`);
    }
    // 2. The embedded runner stops its processes; external runners keep their runs.
    await embedded?.stop();
    // 3. Streams get `event: shutdown`, then the server stops accepting and drains.
    await app.close();
    // 4. Database and lock.
    deps.closeDatabase();
    deps.releaseLock();
  };

  const shutdown = ((signal: string): Promise<void> => {
    if (running) {
      // Second signal: no more waiting.
      hardExit(`zweites Signal ${signal}`);
      return running;
    }
    const timer = setTimer(() => hardExit('Zeitlimit überschritten'), deps.timeoutMs);
    running = graceful(signal).then(
      () => {
        clearTimer(timer);
        deps.exit(0);
      },
      (error: unknown) => {
        clearTimer(timer);
        app.log.error({ err: error }, 'Fehler beim Beenden');
        hardExit('Fehler');
      },
    );
    return running;
  }) as Shutdown;
  Object.defineProperty(shutdown, 'done', { get: () => running });
  return shutdown;
}
