/**
 * Single instance per data directory (HO-2). Two servers on one database would corrupt run state
 * (double claims, double schedules), so `serve` takes `<data>/server.lock` first.
 *
 * The file names pid, process start time and a hash of the host name. A lock is stale when its
 * process is gone or the pid was reused (start time differs). A lock from another host (a second
 * container on the same volume) cannot be judged by pid; there the SQLite probe decides: a live
 * server holds the database open, so `isDatabaseInUse` is true even across containers. The probe
 * runs before the file check and refuses to start whenever someone else has the database open.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { databasePathIn } from '@runlane/db';
import { isDatabaseInUse } from '@runlane/db/backup';
import { exists, processStartTime } from '@runlane/runner-core/orphans';

export const LOCK_FILE = 'server.lock';

export interface InstanceLockRecord {
  pid: number;
  start: string | null;
  host: string;
  at: string;
}

export class InstanceBusyError extends Error {
  readonly holder: InstanceLockRecord | null;
  constructor(dataDir: string, holder: InstanceLockRecord | null) {
    super(
      holder
        ? `Im Datenverzeichnis ${dataDir} läuft bereits ein Server (Prozess ${holder.pid}, gestartet ${holder.at}). Ein zweiter Server auf denselben Daten ist nicht erlaubt.`
        : `Die Datenbank in ${dataDir} wird bereits von einem anderen Prozess benutzt (zum Beispiel ein zweiter Container auf demselben Volume). Ein zweiter Server auf denselben Daten ist nicht erlaubt.`,
    );
    this.name = 'InstanceBusyError';
    this.holder = holder;
  }
}

export interface InstanceLock {
  release(): void;
}

export interface LockOptions {
  /** Test seams. */
  pid?: number;
  host?: string;
  databaseInUse?: (file: string) => boolean;
  processAlive?: (pid: number) => boolean;
  startTimeOf?: (pid: number) => string | null;
  now?: () => Date;
}

export const hostHash = (name = hostname()): string =>
  createHash('sha256').update(name).digest('hex').slice(0, 16);

function read(path: string): InstanceLockRecord | null {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as Partial<InstanceLockRecord>;
    if (!Number.isInteger(value.pid)) return null;
    return {
      pid: value.pid as number,
      start: typeof value.start === 'string' ? value.start : null,
      host: typeof value.host === 'string' ? value.host : '',
      at: typeof value.at === 'string' ? value.at : '',
    };
  } catch {
    return null;
  }
}

/** Takes the lock or throws `InstanceBusyError`. Call before the database is opened. */
export function acquireInstanceLock(dataDir: string, options: LockOptions = {}): InstanceLock {
  const pid = options.pid ?? process.pid;
  const host = options.host ?? hostHash();
  const inUse = options.databaseInUse ?? isDatabaseInUse;
  const alive = options.processAlive ?? ((p: number) => exists(p, false));
  const startOf = options.startTimeOf ?? processStartTime;
  const path = join(dataDir, LOCK_FILE);
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });

  const stale = (holder: InstanceLockRecord): boolean => {
    // Another host: the pid says nothing; the database probe below already decided.
    if (holder.host !== host) return true;
    if (!alive(holder.pid)) return true;
    if (holder.start === null) return false;
    const current = startOf(holder.pid);
    return current !== null && current !== holder.start;
  };

  // A running server (of any host) has the database open.
  const database = databasePathIn(dataDir);
  if (existsSync(database) && inUse(database)) throw new InstanceBusyError(dataDir, read(path));

  const record: InstanceLockRecord = {
    pid,
    start: startOf(pid),
    host,
    at: (options.now?.() ?? new Date()).toISOString(),
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
      return {
        release: () => {
          // Only our own lock: a taken-over file belongs to the new owner.
          const current = read(path);
          if (current && current.pid === pid && current.host === host) {
            rmSync(path, { force: true });
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const holder = read(path);
      if (holder && !stale(holder)) throw new InstanceBusyError(dataDir, holder);
      rmSync(path, { force: true });
    }
  }
  throw new InstanceBusyError(dataDir, read(path));
}
