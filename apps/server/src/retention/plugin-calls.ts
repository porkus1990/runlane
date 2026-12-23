/**
 * The call logs of the plugin gateway (`<data>/logs/plugin-calls/<run>.jsonl`) hold tool inputs
 * such as recipients and mail texts. They are removed after their period, with their run and with
 * the project, and are readable by the owner of the process only.
 */
import { chmodSync, lstatSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { AppContext } from '../context.ts';

const FILE = /^([A-Za-z0-9_-]+)\.jsonl$/;
const DAY_MS = 86_400_000;

export const callLogDir = (dataDir: string): string => join(dataDir, 'logs', 'plugin-calls');

/** Regular files only: nothing is followed out of the folder. */
function callLogs(dataDir: string) {
  const dir = callLogDir(dataDir);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const run = FILE.exec(name)?.[1];
    if (!run) return [];
    const path = join(dir, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    return stat?.isFile() ? [{ run, path, mtime: stat.mtimeMs, mode: stat.mode & 0o777 }] : [];
  });
}

/** Files past their period (`days` 0 = no period) and files whose run no longer exists. */
export function findExpiredCallLogs(ctx: AppContext, days: number, now: number): string[] {
  return callLogs(ctx.config.dataDir)
    .filter((f) => (days > 0 && f.mtime < now - days * DAY_MS) || !ctx.repos.runs.get(f.run))
    .map((f) => f.path);
}

export function removeCallLogs(paths: readonly string[]): number {
  for (const path of paths) rmSync(path, { force: true });
  return paths.length;
}

export function removeRunCallLogs(dataDir: string, runIds: readonly string[]): number {
  const wanted = new Set(runIds);
  return removeCallLogs(
    callLogs(dataDir)
      .filter((f) => wanted.has(f.run))
      .map((f) => f.path),
  );
}

/** Files written by earlier versions were readable by others. */
export function tightenCallLogs(dataDir: string): void {
  for (const file of callLogs(dataDir)) {
    if (file.mode & 0o077) chmodSync(file.path, 0o600);
  }
}
