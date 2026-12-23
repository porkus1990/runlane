/**
 * Bookkeeping for agent processes that must not outlive the runner (HL-1).
 *
 * Every run writes `<data>/runs/<runId>/agent.pid` when the agent process starts. If the runner
 * dies hard (SIGKILL, power loss, OOM), the `exit` hook never runs and the agent keeps working in
 * its own process group. The next runner start reads the leftover files and ends those groups.
 *
 * A pid alone is not proof: after a reboot or a long downtime the number may belong to a stranger.
 * So the file also holds the start time of the process (Linux: `/proc/<pid>/stat`, field 22).
 * A group is only signalled when the leader still exists with exactly that start time, or when the
 * leader is gone but the group id is still in use (the kernel never hands out a pid that is still
 * a group id, so the survivors must be the old group).
 *
 * Without `/proc` (macOS, Windows) there is no start time: such files are only removed, and a
 * group that still looks alive is reported but never killed. Documented in docs/betrieb.md.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

export const AGENT_PID_FILE = 'agent.pid';

export interface AgentPidRecord {
  v: 1;
  /** Process id of the group leader; the group id is the same number. */
  pid: number;
  /** Start time of the process (clock ticks since boot), `null` where `/proc` does not exist. */
  start: string | null;
  /** ISO timestamp of when the record was written. */
  at: string;
}

/**
 * Start time of a process as an opaque string, or `null` if it cannot be told (no such process,
 * no `/proc`). The command name in `/proc/<pid>/stat` may contain spaces and brackets, so the
 * fields are counted after its last closing bracket.
 */
export function processStartTime(pid: number): string | null {
  if (process.platform !== 'linux') return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    // fields[0] is field 3 (state); starttime is field 22.
    const state = fields[0];
    const start = fields[19];
    if (state === 'Z' || !start || !/^\d+$/.test(start)) return null;
    return start;
  } catch {
    return null;
  }
}

/** Whether the process or group `id` exists (signal 0 only checks; EPERM still means it exists). */
export function exists(pid: number, group: boolean): boolean {
  try {
    process.kill(group ? -pid : pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function agentPidPath(runDir: string): string {
  return join(runDir, AGENT_PID_FILE);
}

/** Writes the record for the agent group `pid` (mode 0600). Failure is the caller's to ignore. */
export function writeAgentPid(runDir: string, pid: number): void {
  const record: AgentPidRecord = {
    v: 1,
    pid,
    start: processStartTime(pid),
    at: new Date().toISOString(),
  };
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  writeFileSync(agentPidPath(runDir), JSON.stringify(record), { mode: 0o600 });
}

/**
 * Removes the record after a normal end. A group that is somehow still alive keeps its file, so
 * that the next runner start can end it.
 */
export async function removeAgentPid(runDir: string): Promise<void> {
  try {
    const record = parse(await readFile(agentPidPath(runDir), 'utf8'));
    if (record && process.platform !== 'win32' && exists(record.pid, true)) return;
  } catch {
    // Missing or unreadable: nothing to keep.
  }
  await rm(agentPidPath(runDir), { force: true }).catch(() => {});
}

function parse(text: string): AgentPidRecord | null {
  try {
    const value = JSON.parse(text) as Partial<AgentPidRecord>;
    if (!Number.isInteger(value.pid) || (value.pid as number) <= 1) return null;
    return {
      v: 1,
      pid: value.pid as number,
      start: typeof value.start === 'string' ? value.start : null,
      at: typeof value.at === 'string' ? value.at : '',
    };
  } catch {
    return null;
  }
}

export interface ReapOptions {
  /** How long a group gets between SIGTERM and SIGKILL. */
  graceMs?: number;
  log?: (level: 'info' | 'warn', message: string) => void;
  /** Test seam; defaults to the real clock. */
  sleep?: (ms: number) => Promise<void>;
}

const sleepReal = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Ends agent groups left behind by an earlier runner. Call once on start, before the first claim.
 * Returns the number of groups that were ended.
 */
export async function reapOrphans(dataDir: string, options: ReapOptions = {}): Promise<number> {
  const log = options.log ?? (() => {});
  const grace = options.graceMs ?? 3_000;
  const sleep = options.sleep ?? sleepReal;
  const runs = join(dataDir, 'runs');
  let reaped = 0;
  for (const entry of await readdir(runs, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    const file = agentPidPath(join(runs, entry.name));
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch {
      continue;
    }
    const record = parse(text);
    await rm(file, { force: true }).catch(() => {});
    if (!record) {
      log('warn', `Unlesbare Prozessdatei von Lauf ${entry.name} entfernt.`);
      continue;
    }
    if (process.platform === 'win32' || !exists(record.pid, true)) continue;
    if (!record.start || process.platform !== 'linux') {
      log(
        'warn',
        `Lauf ${entry.name}: Prozessgruppe ${record.pid} lebt vielleicht noch, ist ohne /proc aber nicht sicher zuzuordnen und wird nicht beendet.`,
      );
      continue;
    }
    const current = processStartTime(record.pid);
    // Leader gone but group alive: the survivors are the old group. Leader alive: must match.
    if (current !== null && current !== record.start) continue;
    log('warn', `Lauf ${entry.name}: verwaiste Prozessgruppe ${record.pid} wird beendet.`);
    try {
      process.kill(-record.pid, 'SIGTERM');
      for (let waited = 0; waited < grace && exists(record.pid, true); waited += 50) {
        await sleep(50);
      }
      if (exists(record.pid, true)) process.kill(-record.pid, 'SIGKILL');
      reaped++;
    } catch {
      // Gone in the meantime.
    }
  }
  return reaped;
}
