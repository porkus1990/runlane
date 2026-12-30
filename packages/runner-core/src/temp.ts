/**
 * The temporary folder of one run. Test databases, compilers and test runners write gigabytes
 * there; with the run its folder goes, together with what the agent left running in it.
 */
import { chmod, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

const root = (dataDir: string) => join(dataDir, 'tmp');

export async function createRunTemp(dataDir: string, runId: string): Promise<string> {
  const dir = join(root(dataDir), runId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** The variables that programs on every system read. */
export const tempEnv = (dir: string) => ({ TMPDIR: dir, TEMP: dir, TMP: dir });

/**
 * Services that other runs use as well. They end by themselves and keep nothing in the folder: the
 * Gradle and Kotlin daemons write to the folder Java names, the adb server only a log.
 */
const SHARED = /org\.gradle\.launcher\.daemon|KotlinCompileDaemon|\badb\0(?:.*\0)?fork-server\b/s;

/** Processes that were started with this folder, also those that detached themselves (Linux). */
async function startedWith(dir: string): Promise<number[]> {
  const found: number[] = [];
  for (const name of await readdir('/proc').catch(() => [] as string[])) {
    const pid = Number(name);
    if (!Number.isInteger(pid) || pid === process.pid) continue;
    // Only readable for processes of the same user.
    const env = await readFile(`/proc/${name}/environ`, 'utf8').catch(() => '');
    if (!env.split('\0').includes('TMPDIR=' + dir)) continue;
    const command = await readFile(`/proc/${name}/cmdline`, 'utf8').catch(() => '');
    if (!SHARED.test(command)) found.push(pid);
  }
  return found;
}

/** Folders without write permission cannot be emptied; tests and package caches leave such ones. */
async function makeWritable(dir: string): Promise<void> {
  await chmod(dir, 0o700).catch(() => {});
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => []))
    if (entry.isDirectory()) await makeWritable(join(dir, entry.name));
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
  const remove = () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  await remove().catch(async () => {
    await makeWritable(dir);
    await remove();
  });
}

/** Folders that a runner which was stopped hard left behind; `busy` names the active runs. */
export async function removeStaleTemp(
  dataDir: string,
  busy: (runId: string) => boolean,
  failed: (path: string, error: Error) => void = () => {},
): Promise<void> {
  for (const runId of await readdir(root(dataDir)).catch(() => [] as string[])) {
    if (busy(runId)) continue;
    // One folder that cannot be removed must not keep the others.
    await removeRunTemp(dataDir, runId).catch((error: Error) =>
      failed(join(root(dataDir), runId), error),
    );
  }
}
