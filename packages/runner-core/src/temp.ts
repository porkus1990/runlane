/**
 * The temporary folder of one run. Test databases, compilers and test runners write gigabytes
 * there; with the run its folder goes, together with what the agent left running in it.
 */
import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

const root = (dataDir: string) => join(dataDir, 'tmp');

export async function createRunTemp(dataDir: string, runId: string): Promise<string> {
  const dir = join(root(dataDir), runId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** The variables that programs on every system read. */
export const tempEnv = (dir: string) => ({ TMPDIR: dir, TEMP: dir, TMP: dir });

/** Processes that were started with this folder, also those that detached themselves (Linux). */
async function startedWith(dir: string): Promise<number[]> {
  const found: number[] = [];
  for (const name of await readdir('/proc').catch(() => [] as string[])) {
    const pid = Number(name);
    if (!Number.isInteger(pid) || pid === process.pid) continue;
    // Only readable for processes of the same user.
    const env = await readFile(`/proc/${name}/environ`, 'utf8').catch(() => '');
    if (env.split('\0').includes('TMPDIR=' + dir)) found.push(pid);
  }
  return found;
}

/** Ends what still runs with the folder of a finished run and removes the folder. */
export async function removeRunTemp(dataDir: string, runId: string): Promise<void> {
  const dir = join(root(dataDir), runId);
  // A second look catches what a process started while it was being ended.
  for (let round = 0; round < 3; round++) {
    const pids = await startedWith(dir);
    if (!pids.length) break;
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

/** Folders that a runner which was stopped hard left behind; `busy` names the active runs. */
export async function removeStaleTemp(
  dataDir: string,
  busy: (runId: string) => boolean,
): Promise<void> {
  for (const runId of await readdir(root(dataDir)).catch(() => [] as string[])) {
    if (!busy(runId)) await removeRunTemp(dataDir, runId);
  }
}
