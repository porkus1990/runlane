/**
 * The runner (PLAN 3, 6.1): claims runs, prepares their workspace, drives an executor and reports
 * back. The same class serves as remote runner (WebSocket) and embedded runner (in-process).
 *
 * Everything a run reports is kept until the server acknowledges it and is sent again after a
 * reconnect. It is also appended to a file of the run (`runs/<id>/outbox.jsonl`, see outbox.ts), so
 * a restart of the runner does not lose it either: the next start sends what was not acknowledged
 * (the server stores a `seq` only once) and reports runs that were cut off as failed. Limits:
 * - Per run at most `RUNLANE_RUNNER_EVENT_CAP` events and `RUNLANE_RUNNER_OUTBOX_MAX_MB` of reports.
 *   Beyond that only plain output (log, message, tool call/result) is summarised ("N events
 *   omitted"); status, usage, workspace and the final result are never dropped.
 * - Unwritable file (disk full, rights): the run is stopped with the reason `outbox_failed`
 *   instead of continuing without protection; memory still delivers what was reported.
 * - A crash can lose the last fraction of a second of output (writes are grouped), and an agent
 *   that was running is not resumed: its run is reported as failed (`runner_restarted`).
 */
import {
  errorLog,
  renderSystemText,
  SystemError,
  systemLog,
  type SystemCode,
  type SystemParam,
} from '@runlane/shared';
import { mkdir, readdir, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  createRedactor,
  executionProfileOf,
  idSchema,
  RUNNER_PROTOCOL_VERSION,
  type Redactor,
  type RunEventData,
  type RunnerLimits,
} from '@runlane/shared';
import type { RunDiff } from '@runlane/shared/run-diff';
import { attachmentNote } from '@runlane/prompts';
import {
  finishAllStaged,
  finishStaged,
  removeStagedFiles,
  stageAttachments,
} from './attachments.ts';
import { CLEANUP_INTERVAL_MS, removeEmptyRunDirs, removeIfEmpty, worktreeDays } from './cleanup.ts';
import { assertRequiredTools, checkWorkspace, ConfigError } from './preflight.ts';
import { detectCapabilities, isReadOnlyCard } from './capabilities.ts';
import { readEnv } from './env-alias.ts';
import { agentEnv, gitSecret, PUBLIC_RUN_VALUES } from './env.ts';
import {
  displayFrom,
  type Display,
  type Executor,
  type RunHandle,
  type RunOutcome,
} from './executor.ts';
import { AskWatch, ReportWatch, localMcpConfig, mcpSecrets, restrictionOf } from './mcp.ts';
import { newProjectOf } from './new-project.ts';
import { localExample } from './example.ts';
import {
  OUTBOX_FILE,
  OUTBOX_MAX_AGE_DAYS,
  outboxLimits,
  readOutbox,
  RunOutbox,
  type OutboxLimits,
  type Ref,
} from './outbox.ts';
import { exec } from './process.ts';
import {
  HEARTBEAT_INTERVAL_MS,
  wireToRunnerSchema,
  type Message,
  type ReportedCapabilities,
  type WireToRunner,
  type WireToServer,
} from './protocol.ts';
import { builtinToolsFor } from './restricted.ts';
import { projectsRoot, recentCommits, scanRepos } from './scan.ts';
import { Semaphores } from './semaphores.ts';
import {
  dirSize,
  DiskLowError,
  ensureRoom,
  freeBytes,
  storageLimits,
  type StorageLimits,
} from './storage.ts';
import { selfFenceMs } from './self-fence.ts';
import { exists, reapOrphans, removeAgentPid, writeAgentPid } from './orphans.ts';
import { createRunTemp, removeRunTemp, removeStaleTemp, tempEnv } from './temp.ts';
import type { TerminalSink } from './terminal/control.ts';
import { createTerminalStream, type TerminalStream } from './terminal/stream.ts';
import { AuthError, type Connection } from './transport.ts';
import { RUNNER_VERSION } from './version.ts';
import { REPORT_ONLY_FIELD, reviewHead, reviewPrompt } from './review.ts';
import { Worktrees, type Workspace } from './worktrees.ts';

export type Assignment = Message<WireToRunner, 'assign'>;
export type LogLevel = 'info' | 'warn' | 'error';

export interface RunnerOptions {
  /** Stop after the server acknowledges the first result, even across a reconnect. */
  onSingleRunComplete?: () => void;
  connect: () => Promise<Connection>;
  executors: Executor[];
  dataDir: string;
  limits: RunnerLimits;
  labels?: string[];
  /** Folder whose repositories can be imported; default `RUNLANE_PROJECTS_ROOT`. */
  projectsRoot?: string;
  /** Managed Linux runner: local repositories must resolve beneath this directory. */
  localRepoRoot?: string;
  /** Where runs are visible; default is `RUNLANE_DISPLAY`, else without a terminal. */
  display?: Display;
  version?: string;
  /** Age in days after which unused worktrees are removed; default `RUNLANE_WORKTREE_DAYS`. */
  worktreeDays?: number;
  cleanupIntervalMs?: number;
  log?: (level: LogLevel, message: string) => void;
  heartbeatMs?: number;
  reconnectMinMs?: number;
  reconnectMaxMs?: number;
  /**
   * Without the server for this long the runner ends its agents itself (HL-2); default
   * `RUNLANE_RUNNER_SELF_FENCE_SECONDS`, else the server's lease window plus 30 s.
   */
  selfFenceMs?: number;
  /** Overrides `RUNLANE_RUNNER_EVENT_CAP` / `RUNLANE_RUNNER_OUTBOX_MAX_MB` (events, bytes per run). */
  outboxLimits?: Partial<OutboxLimits>;
  /** How long a cancelled executor may take before the process group is checked (and killed). */
  cancelGraceMs?: number;
  /**
   * After the grace period: how long the runner keeps killing the process group until it is
   * gone, before the run ends with `cancel_failed` (HL-11); default
   * `RUNLANE_CANCEL_TIMEOUT_SECONDS`, else 60 s.
   */
  cancelTimeoutMs?: number;
  /** First pause between two kill attempts (doubles up to 5 s); default 500 ms. */
  cancelRetryMs?: number;
  /** Whether a process group still has members; default `kill(-pgid, 0)`. For tests. */
  groupAlive?: (pgid: number) => boolean;
  /** Overrides `RUNLANE_RUNNER_MAX_GB`, `RUNLANE_RUNNER_MIN_FREE_MB`, `RUNLANE_MIRROR_DAYS` (HL-9). */
  storage?: Partial<StorageLimits>;
  /** Free bytes of the data folder's volume; default `statfs`. For tests. */
  freeBytes?: () => Promise<number | null>;
  /**
   * Runs after the executor, still inside the run; AP 2.5 uses it for tests, push and PR. It gets
   * the outcome and returns the one to report.
   */
  afterRun?: (input: {
    assignment: Assignment;
    workspace: Workspace | null;
    outcome: RunOutcome;
    emit: (event: RunEventData) => void;
    signal: AbortSignal;
    repositoryToken?: (capability: 'fetch' | 'inspect' | 'push' | 'pull') => Promise<string>;
    /** Sends the changes of the run to the server; missing if the connection cannot. */
    uploadDiff?: (diff: RunDiff) => Promise<void>;
    /** Removes the secrets of the run from a text. */
    redact?: (text: string) => string;
  }) => Promise<RunOutcome>;
  /** The server rejected the runner for good (token, protocol version, replaced). */
  onFatal?: (message: string) => void;
}

type StopReason =
  | 'cancelled'
  | 'timed_out'
  | 'budget_exceeded'
  | 'tokens_exceeded'
  | 'turns_exceeded'
  | 'runner_stopped'
  | 'fenced'
  | 'outbox_failed';

interface ActiveRun {
  id: string;
  cardId: string;
  /** Fencing epoch of the assignment, sent with every report; none from an older server. */
  epoch: number | undefined;
  /** How far the run got (P4-3): nothing outside can have happened while still in `prepare`. */
  phase: 'prepare' | 'agent' | 'publish';
  /** The run was given up (lost connection or `stale_epoch`): nothing but its end is reported. */
  fenced: boolean;
  seq: number;
  done: boolean;
  outbox: RunOutbox;
  /** Plain output events left out because of the cap. */
  omitted: number;
  capNoted: boolean;
  abort: AbortController;
  stopReason: StopReason | null;
  handle: RunHandle | null;
  /** Process group of the agent, once known (HL-11). */
  agentPid: number | null;
  /** The agent could not be shown to be gone after a cancel: its worktree stays locked. */
  cancelFailed: boolean;
  /** Web terminal, if the run has one. */
  terminal: { stream: TerminalStream; held: boolean } | null;
  inputs: string[];
  redactor: Redactor;
  asked: AskWatch;
  reported: ReportWatch;
  finished: Promise<void>;
}

const MAX_TEXT = 32 * 1024;
/** Output that may be summarised once a run is over its cap; everything else is kept. */
const SUPPRESSIBLE: ReadonlySet<string> = new Set(['log', 'message', 'tool_call', 'tool_result']);
const SETUP_TIMEOUT_MS = 15 * 60_000;

/** Tells the agent what the merge before its start left behind. */
function mergeNote(workspace: Workspace, conflicts: string[]): string {
  const head = `## Stand des Zielbranchs\n\nDer aktuelle Stand von \`${workspace.defaultBranch}\` wurde in deinen Branch gemergt.`;
  if (!conflicts.length) return `${head} Es gab keine Konflikte.`;
  return `${head} Es gibt Konflikte in diesen Dateien:\n\n${conflicts
    .slice(0, 100)
    .map((f) => `- ${f}`)
    .join(
      '\n',
    )}\n\nLöse sie zuerst so, dass beide Absichten erhalten bleiben (keine Konfliktmarker, kein Abbruch der Zusammenführung, kein Rebase), dann \`git add\` und \`git commit\`.`;
}

/** Keeps single events small enough for the transport and the database. */
function truncate<T>(value: T): T {
  if (typeof value === 'string') {
    return (value.length > MAX_TEXT ? `${value.slice(0, MAX_TEXT)} …[gekürzt]` : value) as T;
  }
  if (Array.isArray(value)) return value.map(truncate) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, truncate(v)])) as T;
  }
  return value;
}

export class RunnerAgent {
  readonly resources: Semaphores;
  readonly worktrees: Worktrees;
  runnerId: string | null = null;

  #options: RunnerOptions;
  #dataDir: string;
  #runs = new Map<string, ActiveRun>();
  #capabilities: ReportedCapabilities | null = null;
  #connection: Connection | null = null;
  #welcomed = false;
  #claimPending = false;
  #stopped = false;
  #exampleRunning = false;
  #heartbeat: NodeJS.Timeout | null = null;
  #reconnect: NodeJS.Timeout | null = null;
  #delay = 0;
  #fenceTimer: NodeJS.Timeout | null = null;
  /** Grace of the server for a silent runner, from the last `welcome`. */
  #lostGraceMs: number | null = null;
  #cleanupTimer: NodeJS.Timeout | null = null;
  #cleaning: Promise<void> | null = null;
  #outboxLimits: OutboxLimits = outboxLimits(process.env);
  /** Outboxes of runs of an earlier process, sent until the server has acknowledged the end. */
  #recovered = new Map<string, RunOutbox>();

  constructor(options: RunnerOptions) {
    this.#options = options;
    this.#dataDir = resolve(options.dataDir);
    this.resources = new Semaphores(options.limits.resources);
    this.worktrees = new Worktrees(this.#dataDir, options.localRepoRoot);
  }

  /** Detects the executors and starts connecting; returns without waiting for the server. */
  async start(): Promise<void> {
    await mkdir(this.#dataDir, { recursive: true, mode: 0o700 });
    this.#capabilities = await detectCapabilities(
      this.#options.executors,
      this.#options.labels ?? [],
    );
    this.#capabilities.storage = await this.#spaceReport();
    // Agents of an earlier runner that died hard must be gone before any run is claimed.
    await reapOrphans(this.#dataDir, { log: (level, message) => this.#log(level, message) }).catch(
      (error: Error) => this.#log('warn', `Verwaiste Prozesse nicht geprüft: ${error.message}`),
    );
    await finishAllStaged(this.#dataDir, (message) => this.#log('warn', message));
    await this.#recoverOutboxes();
    void this.#connect();
    void this.cleanup();
    this.#cleanupTimer = setInterval(
      () => void this.cleanup(),
      this.#options.cleanupIntervalMs ?? CLEANUP_INTERVAL_MS,
    );
    this.#cleanupTimer.unref();
  }

  /**
   * Picks up the outbox files of runs this runner could not finish reporting before it went down.
   * A run without a final message was cut off with the process: the end is added as failed.
   */
  async #recoverOutboxes(): Promise<void> {
    const runsDir = join(this.#dataDir, 'runs');
    const entries = await readdir(runsDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || !idSchema.safeParse(entry.name).success) continue;
      const path = join(runsDir, entry.name, OUTBOX_FILE);
      const info = await stat(path).catch(() => null);
      if (!info) continue;
      if (Date.now() - info.mtimeMs > OUTBOX_MAX_AGE_DAYS * 24 * 60 * 60_000) {
        await unlink(path).catch(() => {});
        this.#log(
          'warn',
          `Ausgangspuffer von Lauf ${entry.name} ist älter als ${OUTBOX_MAX_AGE_DAYS} Tage und wurde verworfen.`,
        );
        continue;
      }
      const recovered = readOutbox(path);
      if (!recovered) continue;
      const outbox = new RunOutbox(path, (error) =>
        this.#log('error', `Ausgangspuffer: ${error.message}`),
      );
      outbox.adopt(recovered);
      if (!recovered.pending.has('finished')) {
        const finished: WireToServer = {
          type: 'finished',
          run_id: entry.name,
          status: 'failed',
          exit_reason: 'runner_restarted',
          result: null,
          usage: null,
          session_ref: null,
          ...(recovered.epoch === undefined ? {} : { epoch: recovered.epoch }),
        };
        outbox.add('finished', JSON.stringify(finished), true);
      }
      this.#recovered.set(entry.name, outbox);
      this.#log(
        'info',
        `Lauf ${entry.name}: ${outbox.pending.size} unbestätigte Meldungen werden erneut gesendet.`,
      );
    }
  }

  /** Removes old worktrees and empty run folders; runs at start and then periodically. */
  cleanup(): Promise<void> {
    return (this.#cleaning ??= this.#cleanup()
      .catch((error: Error) => this.#log('warn', `Aufräumen fehlgeschlagen: ${error.message}`))
      .finally(() => (this.#cleaning = null)));
  }

  async #cleanup(): Promise<void> {
    const days = this.#options.worktreeDays ?? worktreeDays(readEnv(process.env, 'WORKTREE_DAYS'));
    if (days > 0) {
      const removed = await this.worktrees.removeStale(
        Date.now() - days * 24 * 60 * 60_000,
        (path, error) => this.#log('warn', `Nicht aufgeräumt: ${path}: ${error.message}`),
      );
      if (removed.length) this.#log('info', `${removed.length} alte Worktrees entfernt.`);
    }
    // HL-9: mirrors nobody has used for a long time, then `git gc` for the rest.
    const mirrorDays = this.#storage().mirrorDays;
    if (mirrorDays > 0) {
      const before = Date.now() - mirrorDays * 24 * 60 * 60_000;
      for (const item of await this.worktrees.listIdleMirrors()) {
        if (item.mtimeMs >= before) continue;
        if (await this.worktrees.removeMirror(item, before).catch(() => false)) {
          this.#log('info', `Ungenutzter Mirror entfernt: ${item.mirror}`);
        }
      }
    }
    await this.worktrees
      .maintain((path, error) =>
        this.#log('warn', `Wartung nicht möglich: ${path}: ${error.message}`),
      )
      .catch(() => {});
    await removeStaleTemp(
      this.#dataDir,
      (id) => {
        const run = this.#runs.get(id);
        return !!run && (!run.done || !!run.cancelFailed);
      },
      (path, error) => this.#log('warn', `Wartung nicht möglich: ${path}: ${error.message}`),
    );
    await removeEmptyRunDirs(this.#dataDir, (name) =>
      [...this.#runs.values()].some(
        (run) => !run.done && (name === run.id || name === `card-${run.cardId}`),
      ),
    );
  }

  async #spaceReport() {
    const free = await (this.#options.freeBytes ?? (() => freeBytes(this.#dataDir)))().catch(
      () => null,
    );
    return { free_bytes: free, min_bytes: Math.max(0, Math.floor(this.#storage().minFreeBytes)) };
  }
  #storage(): StorageLimits {
    return { ...storageLimits(process.env), ...this.#options.storage };
  }

  /** Quota and free space before a run starts (HL-9); throws `DiskLowError` if it cannot be met. */
  async #ensureRoom(): Promise<void> {
    const limits = this.#storage();
    await ensureRoom(limits, {
      used: () => dirSize(this.#dataDir),
      free: () => (this.#options.freeBytes ?? (() => freeBytes(this.#dataDir)))(),
      worktrees: async () =>
        (await this.worktrees.listFinished()).map((item) => ({
          path: item.workdir,
          mtimeMs: item.mtimeMs,
          remove: () => this.worktrees.removeFinished(item),
        })),
      mirrors: async () =>
        (await this.worktrees.listIdleMirrors()).map((item) => ({
          path: item.mirror,
          mtimeMs: item.mtimeMs,
          remove: () => this.worktrees.removeMirror(item),
        })),
      log: (message) => this.#log('info', message),
    });
  }

  /** Cancels active runs, reports them if connected and disconnects. */
  async stop(): Promise<void> {
    if (this.#stopped) return;
    this.#stopped = true;
    if (this.#cleanupTimer) clearInterval(this.#cleanupTimer);
    if (this.#reconnect) clearTimeout(this.#reconnect);
    this.#clearFenceTimer();
    const runs = [...this.#runs.values()].filter((run) => !run.done);
    for (const run of runs) this.#stopRun(run, 'runner_stopped');
    await Promise.all(runs.map((run) => run.finished));
    await this.#cleaning;
    for (const run of this.#runs.values()) run.outbox.close();
    for (const outbox of this.#recovered.values()) outbox.close();
    this.#disconnect();
  }

  get activeRuns(): number {
    return [...this.#runs.values()].filter((run) => !run.done).length;
  }

  #log(level: LogLevel, message: string): void {
    this.#options.log?.(level, message);
  }

  async #connect(): Promise<void> {
    let connection: Connection;
    try {
      connection = await this.#options.connect();
    } catch (error) {
      if (error instanceof AuthError) return this.#fatal(error.message);
      this.#log('warn', `Keine Verbindung zum Server: ${(error as Error).message}`);
      return this.#retry();
    }
    if (this.#stopped) return connection.close();
    this.#connection = connection;
    connection.onMessage((data) => this.#receive(data));
    connection.onClose(() => {
      if (this.#connection !== connection) return;
      this.#disconnect();
      if (!this.#stopped) {
        this.#log('warn', 'Verbindung zum Server getrennt.');
        this.#retry();
      }
    });
    this.#send({
      type: 'hello',
      protocol_version: RUNNER_PROTOCOL_VERSION,
      version: this.#options.version ?? RUNNER_VERSION,
      capabilities: this.#capabilities!,
      limits: this.#options.limits,
      running_runs: [...this.#runs.keys()],
      ...this.#epochs(),
    });
  }

  /** Epoch of every run that has one, for `hello` and `heartbeat`. */
  #epochs(): { run_epochs?: Record<string, number> } {
    const entries = [...this.#runs.values()]
      .filter((run) => run.epoch !== undefined)
      .map((run) => [run.id, run.epoch!] as const);
    return entries.length > 0 ? { run_epochs: Object.fromEntries(entries) } : {};
  }

  #clearFenceTimer(): void {
    if (this.#fenceTimer) clearTimeout(this.#fenceTimer);
    this.#fenceTimer = null;
  }

  /**
   * Self-fencing (HL-2): the server gives a run up after its lease window and may hand it out
   * again, so an agent that cannot be told to stop must stop on its own.
   */
  #armFence(): void {
    if (this.#fenceTimer || this.#stopped) return;
    const window =
      this.#options.selfFenceMs ??
      selfFenceMs(
        readEnv(process.env, 'RUNNER_SELF_FENCE_SECONDS'),
        this.#lostGraceMs === null ? undefined : this.#lostGraceMs + 30_000,
      );
    this.#fenceTimer = setTimeout(() => {
      this.#fenceTimer = null;
      const open = [...this.#runs.values()].filter((run) => !run.done);
      if (open.length > 0) {
        this.#log(
          'warn',
          `Seit ${Math.round(window / 1000)} s ohne Server: ${open.length} Lauf/Läufe werden beendet, die Arbeit bleibt lokal.`,
        );
      }
      for (const run of this.#runs.values()) this.#fence(run);
    }, window);
    this.#fenceTimer.unref();
  }

  /**
   * Stops the agent and keeps the work (branch, worktree) on this machine. Only the end of the run
   * is reported later, so the server can note it; queued events are dropped.
   */
  #fence(run: ActiveRun): void {
    if (run.fenced) return;
    run.fenced = true;
    for (const ref of [...run.outbox.pending.keys()]) if (ref !== 'finished') run.outbox.ack(ref);
    if (!run.done) this.#stopRun(run, 'fenced');
  }

  #retry(): void {
    if (this.#stopped) return;
    const min = this.#options.reconnectMinMs ?? 1_000;
    const max = this.#options.reconnectMaxMs ?? 30_000;
    this.#delay = Math.min(max, this.#delay ? this.#delay * 2 : min);
    this.#reconnect = setTimeout(() => void this.#connect(), this.#delay);
  }

  #disconnect(): void {
    const connection = this.#connection;
    this.#connection = null;
    this.#welcomed = false;
    this.#claimPending = false;
    this.#armFence();
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    this.#heartbeat = null;
    connection?.close();
  }

  #fatal(message: string): void {
    this.#log('error', message);
    void this.stop().then(() => this.#options.onFatal?.(message));
  }

  #send(message: WireToServer): void {
    this.#connection?.send(JSON.stringify(message));
  }

  #receive(data: string): void {
    let message: WireToRunner;
    try {
      message = wireToRunnerSchema.parse(JSON.parse(data));
    } catch {
      // Never log the content: an assignment carries secrets.
      this.#log('warn', 'Unverständliche Nachricht vom Server ignoriert.');
      return;
    }
    switch (message.type) {
      case 'welcome':
        this.#lostGraceMs = message.lost_grace_ms ?? null;
        return this.#welcome(message.runner_id);
      case 'error':
        if (
          [
            'runner.replaced',
            'protocol.incompatible',
            'auth.worker_unbound',
            'auth.worker_token_required',
          ].includes(message.code)
        ) {
          return this.#fatal(message.message);
        }
        this.#log('warn', `Server meldet: ${message.message}`);
        return;
      case 'assign':
        return this.#assign(message);
      case 'ack': {
        const run = this.#runs.get(message.run_id);
        run?.outbox.ack(message.ref);
        const old = this.#recovered.get(message.run_id);
        if (old) {
          old.ack(message.ref);
          if (message.ref === 'finished') this.#dropOutbox(message.run_id, old);
        }
        if (run && message.ref === 'finished') {
          run.outbox.remove();
          this.#removeRunDir(run.id);
          this.#runs.delete(run.id);
          const done = this.#options.onSingleRunComplete;
          if (done) void this.stop().then(done);
        }
        return;
      }
      case 'cancel': {
        const run = this.#runs.get(message.run_id);
        if (run) {
          if (!run.done) this.#stopRun(run, 'cancelled');
          return;
        }
        // Unknown here: report it as cancelled so that the server can close it.
        this.#send({
          type: 'finished',
          run_id: message.run_id,
          status: 'cancelled',
          exit_reason: 'run_not_found',
          result: null,
          usage: null,
          session_ref: null,
        });
        return;
      }
      case 'stale_epoch': {
        const run = this.#runs.get(message.run_id);
        if (!run) return;
        this.#log(
          'warn',
          'Der Server hat den Lauf neu vergeben: Agent wird beendet, Arbeit bleibt lokal.',
        );
        this.#fence(run);
        return;
      }
      case 'retire':
        void this.worktrees
          .removeRetired(message.cards)
          .catch((error: Error) => this.#log('warn', `Nicht aufgeräumt: ${error.message}`));
        return;
      case 'input': {
        const run = this.#runs.get(message.run_id);
        if (!run || run.done) return;
        if (run.handle) void run.handle.sendInput(message.text).catch(() => {});
        else run.inputs.push(message.text);
        return;
      }
      case 'approval': {
        const handle = this.#runs.get(message.run_id)?.handle;
        void handle
          ?.approval?.(message.approval_id, message.decision, message.note)
          .catch(() => {});
        return;
      }
      case 'terminal_control': {
        const run = this.#runs.get(message.run_id);
        if (run && !run.done) run.handle?.terminal?.(message.control);
        return;
      }
      case 'example': {
        const { request_id } = message;
        if (this.#exampleRunning)
          return this.#send({ type: 'example_result', request_id, reason: 'failed' });
        this.#exampleRunning = true;
        void localExample(this.#dataDir)
          .catch(() => 'failed' as const)
          .then((reason) => this.#send({ type: 'example_result', request_id, reason }))
          .finally(() => {
            this.#exampleRunning = false;
          });
        return;
      }
      case 'scan':
        void this.#scan(message.request_id);
        return;
      case 'config':
        return;
    }
  }

  async #scan(requestId: string): Promise<void> {
    const root = projectsRoot(this.#options.projectsRoot ?? readEnv(process.env, 'PROJECTS_ROOT'));
    const answer = { type: 'scan_result' as const, request_id: requestId, root };
    if (!root) return this.#send({ ...answer, repos: [], error: 'not_configured' });
    try {
      this.#send({
        ...answer,
        repos: await scanRepos(root, !!this.#options.localRepoRoot),
        error: null,
      });
    } catch (error) {
      this.#send({ ...answer, repos: [], error: (error as Error).message });
    }
  }

  #welcome(runnerId: string): void {
    this.runnerId = runnerId;
    this.#welcomed = true;
    this.#delay = 0;
    this.#clearFenceTimer();
    this.#log('info', 'Mit dem Server verbunden.');
    for (const outbox of this.#recovered.values()) {
      for (const data of outbox.pending.values()) this.#connection?.send(data);
    }
    for (const run of this.#runs.values()) {
      for (const data of run.outbox.pending.values()) this.#connection?.send(data);
      // A restarted server has forgotten the terminals.
      if (run.terminal && !run.done) {
        this.#send({ type: 'terminal_state', run_id: run.id, held: run.terminal.held });
      }
    }
    this.#heartbeat = setInterval(() => {
      const capabilities = this.#capabilities;
      this.#send({
        type: 'heartbeat',
        running_runs: [...this.#runs.keys()],
        ...this.#epochs(),
        storage: capabilities?.storage,
      });
      if (capabilities)
        void this.#spaceReport().then((report) => {
          capabilities.storage = report;
        });
    }, this.#options.heartbeatMs ?? HEARTBEAT_INTERVAL_MS);
    this.#claim();
  }

  #claim(): void {
    if (!this.#welcomed || this.#stopped || this.#claimPending) return;
    if (this.#options.onSingleRunComplete && this.#runs.size) return;
    if (this.activeRuns >= this.#options.limits.max_parallel) return;
    this.#claimPending = true;
    this.#send({ type: 'claim' });
  }

  #assign(assignment: Assignment): void {
    this.#claimPending = false;
    const id = assignment.run.id;
    if (
      this.#runs.has(id) ||
      this.#stopped ||
      (this.#options.onSingleRunComplete && this.#runs.size)
    )
      return;
    const redactor = createRedactor();
    for (const token of mcpSecrets(assignment.mcp_config)) redactor.addSecret(token);
    for (const [name, secret] of Object.entries(assignment.secrets)) {
      // Redacting an address would garble the pull request address.
      if (PUBLIC_RUN_VALUES.has(name)) continue;
      redactor.addSecret(secret);
      redactor.addSecret(Buffer.from(`x-access-token:${secret}`).toString('base64'));
    }
    const run: ActiveRun = {
      id,
      cardId: assignment.card.id,
      epoch: assignment.epoch,
      phase: 'prepare',
      fenced: false,
      seq: 0,
      done: false,
      outbox: new RunOutbox(join(this.#dataDir, 'runs', id, OUTBOX_FILE), (error) =>
        this.#outboxFailed(run, error),
      ),
      omitted: 0,
      capNoted: false,
      abort: new AbortController(),
      stopReason: null,
      handle: null,
      agentPid: null,
      cancelFailed: false,
      terminal: null,
      inputs: [],
      redactor,
      asked: new AskWatch(),
      reported: new ReportWatch(),
      finished: Promise.resolve(),
    };
    this.#runs.set(id, run);
    run.finished = this.#execute(run, assignment);
    this.#claim();
  }

  #report(run: ActiveRun, ref: Ref, message: WireToServer): void {
    if (run.fenced && ref !== 'finished') return;
    const stamped =
      run.epoch !== undefined &&
      (message.type === 'event' || message.type === 'workspace' || message.type === 'finished')
        ? { ...message, epoch: run.epoch }
        : message;
    const data = JSON.stringify(stamped);
    run.outbox.add(ref, data, ref === 'finished' || ref === 'workspace');
    if (this.#welcomed) this.#connection?.send(data);
  }

  /** Deletes the run's folder if nothing but the (now removed) outbox kept it. */
  #removeRunDir(id: string): void {
    const dir = join(this.#dataDir, 'runs', id);
    removeIfEmpty(join(dir, 'work'));
    removeIfEmpty(dir);
  }

  #dropOutbox(id: string, outbox: RunOutbox): void {
    outbox.remove();
    this.#recovered.delete(id);
    this.#removeRunDir(id);
  }

  /** Disk full or no rights: a run that cannot be protected stops with a clear reason. */
  #outboxFailed(run: ActiveRun, error: Error): void {
    this.#log('error', `Ausgangspuffer von Lauf ${run.id} nicht beschreibbar: ${error.message}`);
    if (run.done) return;
    this.#emit(run, systemLog('error', 'log.outbox_failed', { message: error.message }), true);
    this.#stopRun(run, 'outbox_failed');
  }

  #emit(run: ActiveRun, event: RunEventData, force = false): void {
    // An executor given up after a cancel may still produce events.
    if (run.done) return;
    const limits = {
      maxEvents: this.#options.outboxLimits?.maxEvents ?? this.#outboxLimits.maxEvents,
      maxBytes: this.#options.outboxLimits?.maxBytes ?? this.#outboxLimits.maxBytes,
    };
    if (
      !force &&
      SUPPRESSIBLE.has(event.type) &&
      (run.outbox.events >= limits.maxEvents || run.outbox.bytes >= limits.maxBytes)
    ) {
      run.omitted++;
      if (!run.capNoted) {
        run.capNoted = true;
        this.#emit(
          run,
          systemLog('warn', 'log.event_cap', {
            events: limits.maxEvents,
            mib: Math.round(limits.maxBytes / 1024 / 1024),
          }),
          true,
        );
      }
      return;
    }
    const seq = run.seq++;
    const clean = truncate(run.redactor.redactDeep(event));
    this.#report(run, seq, { type: 'event', run_id: run.id, seq, event: clean });
  }

  /** The screen of a web terminal is live only: redacted, sent once, never stored for resending. */
  #terminalSink(run: ActiveRun): TerminalSink {
    const open = () => {
      if (run.terminal) return run.terminal;
      // Credentials of the runner itself reach the agent's environment and could show up.
      for (const [name, value] of Object.entries(process.env)) {
        if (value && /(TOKEN|SECRET|PASSWORD|_KEY)$/.test(name)) run.redactor.addSecret(value);
      }
      const stream = createTerminalStream(run.redactor.redact, (data) => {
        if (this.#welcomed) this.#send({ type: 'terminal_output', run_id: run.id, data });
      });
      return (run.terminal = { stream, held: false });
    };
    return {
      output: (data) => {
        if (!run.done) open().stream.push(data);
      },
      state: (held) => {
        if (run.done) return;
        open().held = held;
        this.#send({ type: 'terminal_state', run_id: run.id, held });
      },
    };
  }

  #stopRun(run: ActiveRun, reason: StopReason): void {
    if (run.stopReason) return;
    run.stopReason = reason;
    run.abort.abort(new Error(reason));
    void run.handle?.cancel().catch(() => {});
  }

  async #execute(run: ActiveRun, assignment: Assignment): Promise<void> {
    const { run: record, limits } = assignment;
    const runDir = join(this.#dataDir, 'runs', run.id);
    const timeout = setTimeout(
      () => this.#stopRun(run, 'timed_out'),
      limits.max_runtime_min * 60_000,
    );
    let workspace: Workspace | null = null;
    const head = reviewHead(assignment.card.fields);
    const reportOnly = head !== null || assignment.card.fields[REPORT_ONLY_FIELD] === true;
    const readOnly = reportOnly || isReadOnlyCard(assignment.card.fields);
    let outcome: RunOutcome;
    try {
      // The run's folder holds the outbox file, so it must exist before anything is reported.
      await mkdir(runDir, { recursive: true, mode: 0o700 });
      this.#emit(run, { type: 'status', payload: { status: 'preparing' } });
      await this.#ensureRoom();
      const temp = tempEnv(await createRunTemp(this.#dataDir, run.id));
      const executor = this.#options.executors.find((e) => e.id === record.executor);
      if (!executor)
        throw new ConfigError('runner_configuration', {
          code: 'log.executor_unknown',
          params: { executor: record.executor },
        });
      if (this.#capabilities?.agent_auth?.[record.executor] === 'missing')
        throw new ConfigError('agent_login_missing', {
          code: 'log.login_missing',
          params: { executor: record.executor },
        });
      const configured = executionProfileOf(assignment.project.defaults);
      if (!configured || configured === 'isolated' || assignment.execution_profile === 'isolated') {
        throw new ConfigError('runner_configuration', 'execution.vm_unavailable');
      }
      const noShell = configured === 'no_shell' || assignment.execution_profile === 'no_shell';

      if (
        limits.strict_cost_micros !== undefined &&
        (process.env.NODE_ENV !== 'test' ||
          record.executor !== 'fake' ||
          executor.strictCostFixture !== true)
      ) {
        throw new ConfigError('runner_configuration', 'costs.unbounded');
      }

      // Without a repository the folder is per card: agent CLIs find a session again only in the
      // folder it started in (answers to questions continue it).
      const restricted = !assignment.repo && assignment.card.kind !== 'code';
      const restriction =
        restrictionOf(assignment.mcp_config) ?? (noShell ? 'no_shell' : undefined);
      if (['research', 'action'].includes(assignment.card.kind) && !restriction) {
        throw new ConfigError('runner_configuration', { code: 'log.shell_lock_missing' });
      }
      if ((restricted || restriction) && !executor.restrictsTools) {
        throw new ConfigError('runner_configuration', {
          code: 'log.cannot_restrict',
          params: { executor: record.executor },
        });
      }
      let workdir = restricted
        ? join(this.#dataDir, 'runs', `card-${assignment.card.id}`)
        : join(runDir, 'work');
      // The run's own folder holds `mcp.json`, outside of what the agent works in.
      await mkdir(runDir, { recursive: true, mode: 0o700 });
      await mkdir(workdir, { recursive: true, mode: 0o700 });
      if (assignment.repo) {
        const input = {
          repo: assignment.repo,
          project: assignment.project,
          card: assignment.card,
          attempt: record.attempt,
          runnerId: this.runnerId!,
          runId: run.id,
          token: gitSecret(assignment.secrets, 'TOKEN'),
          baseUrl: gitSecret(assignment.secrets, 'BASE_URL'),
          signal: run.abort.signal,
          ...(head ? { at: head } : {}),
        };
        const empty = newProjectOf(assignment.mcp_config)?.empty
          ? await this.worktrees.prepareEmpty(input)
          : null;
        workspace = empty ?? (await this.worktrees.prepare(input));
        workdir = workspace.workdir;
      } else if (assignment.card.kind === 'code') {
        throw new ConfigError('runner_configuration', { code: 'log.no_repository' });
      }
      const restrictedEdit = noShell || restriction === 'plan' || restriction === 'no_shell';
      const merge =
        assignment.merge_base && workspace && !workspace.initial && !readOnly && !restrictedEdit
          ? await this.worktrees.mergeDefault(workspace)
          : null;
      this.#report(run, 'workspace', {
        type: 'workspace',
        run_id: run.id,
        workdir,
        branch: workspace?.branch || null,
      });

      const checksTools =
        workspace &&
        assignment.repo &&
        assignment.card.kind === 'code' &&
        !restriction &&
        !readOnly &&
        record.executor !== 'fake';
      if (checksTools && assignment.repo) {
        if (
          assignment.card.agent_config.repo_id &&
          assignment.card.agent_config.repo_id !== assignment.repo.id
        )
          throw new ConfigError('runner_configuration', { code: 'log.repository_mismatch' });
        const { tools, missing } = checkWorkspace(workdir);
        this.#emit(
          run,
          systemLog('info', 'log.repository_tools', {
            name: assignment.repo.name,
            tools: tools.join(', '),
          }),
        );
        if (missing.length) {
          this.#emit(run, systemLog('warn', 'log.tools_missing', { tools: missing.join(', ') }));
        }
      }
      const setup = assignment.project.defaults.setup_command;
      if (workspace && setup && !readOnly && !restriction) {
        // From here on project code may have reached the outside world.
        run.phase = 'agent';
        await this.#setup(run, setup, workdir, temp);
      }
      if (checksTools) assertRequiredTools(assignment.project.defaults.required_tools);

      let mcpConfigPath: string | null = null;
      if (assignment.mcp_config) {
        mcpConfigPath = join(runDir, 'mcp.json');
        const config = localMcpConfig(assignment.mcp_config, this.#connection?.serverUrl);
        await writeFile(mcpConfigPath, JSON.stringify(config), { mode: 0o600 });
      }
      run.abort.signal.throwIfAborted();
      // The agent of a read-only run has no shell, so the history comes with the prompt.
      const commits = readOnly && workspace ? await recentCommits(workdir) : null;
      const review = head && workspace ? await reviewPrompt(this.worktrees, workspace) : null;

      const attached = await this.#stageAttachments(run, assignment, workspace);

      run.phase = 'agent';
      run.handle = await executor.start({
        runId: run.id,
        workdir,
        prompt: [
          assignment.prompt,
          attachmentNote(attached),
          merge ? mergeNote(workspace!, merge.conflicts) : null,
          review,
          commits ? `## Letzte Commits\n\n${commits}` : null,
        ]
          .filter(Boolean)
          .join('\n\n'),
        readOnly,
        ...(reportOnly ? { reportOnly } : {}),
        mcpConfigPath,
        env: { ...agentEnv(process.env, assignment.secrets, noShell), ...temp },
        model: record.model,
        maxRuntimeMin: limits.max_runtime_min,
        maxCostUsd: limits.max_cost_usd,
        strictCostMicros: limits.strict_cost_micros,
        display: this.#options.display ?? displayFrom(readEnv(process.env, 'DISPLAY')),
        label: `${assignment.project.slug.toUpperCase()}-${assignment.card.number}`,
        restrict: restriction,
        terminal: this.#terminalSink(run),
        resumeSessionRef: noShell ? null : record.session_ref,
        onSpawn: (pid) => {
          run.agentPid = pid;
          try {
            writeAgentPid(runDir, pid);
          } catch (error) {
            this.#log('warn', `Prozessdatei nicht geschrieben: ${(error as Error).message}`);
          }
        },
        // A column trigger may set the level; its restriction also takes the web tools.
        ...(restricted
          ? {
              builtinTools:
                noShell || restriction === 'every_step'
                  ? []
                  : builtinToolsFor(assignment.card, assignment.project),
            }
          : {}),
      });
      // A cancel may have arrived while the executor was starting.
      if (run.abort.signal.aborted) void run.handle.cancel().catch(() => {});
      else this.#emit(run, { type: 'status', payload: { status: 'running' } });
      for (const text of run.inputs.splice(0)) await run.handle.sendInput(text);

      outcome = await this.#follow(run, run.handle, limits);
      // Only Runlane says which words of a result it wrote itself.
      delete outcome.result?.system_texts;
      // Before anything commits or looks at the folder.
      if (workspace) await removeStagedFiles(this.#dataDir, workdir);
      // A run that waits for the human (question, approval) or may only plan or read is not
      // done: nothing to test or publish yet.
      const planning = restriction === 'plan';
      if (noShell && workspace && outcome.status === 'succeeded' && !run.stopReason && !planning) {
        const reported = run.reported.report;
        const result = {
          ...outcome.result,
          ...reported,
          summary: reported?.summary ?? outcome.result?.summary ?? assignment.card.title,
        };
        delete result.tests;
        delete result.pr_url;
        delete result.revision;
        const skipped = renderSystemText('de', { code: 'point.publish_no_shell' });
        result.open_points = [skipped, ...(result.open_points ?? [])];
        result.system_texts = [{ message: skipped, code: 'point.publish_no_shell' }];
        outcome = { ...outcome, result };
      }
      if (merge && workspace && outcome.status === 'succeeded' && !run.asked.pending) {
        if ((await this.worktrees.concludeMerge(workdir)) === 'unresolved') {
          this.#emit(run, systemLog('error', 'log.merge_unresolved'));
          outcome = { ...outcome, status: 'failed', exit_reason: 'merge_conflict' };
        }
      }
      if (workspace) await finishStaged(this.#dataDir, workdir);
      if (
        this.#options.afterRun &&
        !run.stopReason &&
        !readOnly &&
        !noShell &&
        !planning &&
        !run.asked.pending
      ) {
        run.phase = 'publish';
        // The pull request carries the agent's report, without secrets.
        const reported = run.reported.report;
        outcome = await this.#options.afterRun({
          assignment,
          workspace,
          outcome: {
            ...outcome,
            result: run.redactor.redactDeep(
              reported ? { ...outcome.result, ...reported } : outcome.result,
            ),
          },
          emit: (event) => this.#emit(run, event),
          signal: run.abort.signal,
          redact: run.redactor.redact,
          ...(this.#connection?.uploadDiff
            ? {
                uploadDiff: async (diff: RunDiff) => {
                  const body = JSON.stringify({
                    ...(run.epoch === undefined ? {} : { epoch: run.epoch }),
                    diff,
                  });
                  if (!this.#connection?.uploadDiff) throw new SystemError('log.no_connection');
                  await this.#connection.uploadDiff(run.id, body, run.abort.signal);
                },
              }
            : {}),
          ...(assignment.secrets.RUNLANE_GIT_GRANT
            ? {
                repositoryToken: async (capability) => {
                  const server = this.#connection?.serverUrl;
                  const path = assignment.secrets.RUNLANE_GIT_GRANT_PATH;
                  if (!server || path !== '/api/runner-git/credential')
                    throw new SystemError('log.github_app_unreachable');
                  const response = await fetch(server.replace(/\/+$/, '') + path, {
                    method: 'POST',
                    headers: {
                      Authorization: `Bearer ${assignment.secrets.RUNLANE_GIT_GRANT}`,
                      'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ capability }),
                    redirect: 'error',
                    signal: AbortSignal.any([run.abort.signal, AbortSignal.timeout(15_000)]),
                  });
                  if (!response.ok) {
                    await response.body?.cancel().catch(() => {});
                    throw new SystemError(
                      response.status === 403
                        ? 'log.github_app_denied'
                        : 'log.github_app_unreachable',
                    );
                  }
                  const { token } = (await response.json()) as { token?: string };
                  if (!token || typeof token !== 'string')
                    throw new SystemError('log.github_app_missing');
                  run.redactor.addSecret(token);
                  return token;
                },
              }
            : {}),
        });
      }
    } catch (error) {
      void run.handle?.cancel().catch(() => {});
      if (!run.stopReason) this.#emit(run, errorLog('error', error));
      outcome = {
        status: 'failed',
        exit_reason:
          error instanceof DiskLowError || error instanceof ConfigError
            ? error.exitReason
            : run.handle
              ? 'executor_error'
              : 'prepare_failed',
        result: null,
        usage: null,
        session_ref: null,
      };
    } finally {
      clearTimeout(timeout);
      // Before the resource goes to the next run: test databases and builds still use the machine.
      if (!run.cancelFailed)
        await removeRunTemp(this.#dataDir, run.id).catch((error: Error) =>
          this.#log('warn', `Temporärer Ordner nicht aufgeräumt: ${error.message}`),
        );
      this.resources.releaseHolder(run.id);
      // Also after a failure or a cancel: nothing of the attachments stays behind.
      if (workspace) {
        await finishStaged(this.#dataDir, workspace.workdir).catch((error: Error) =>
          this.#log('warn', `Anhänge nicht aufgeräumt: ${error.message}`),
        );
      }
      // An agent that could not be ended may still write there: the folder stays locked (HL-11).
      if (workspace && !run.cancelFailed) this.worktrees.release(workspace.workdir);
      if (workspace && readOnly && !run.cancelFailed) {
        await this.worktrees.remove(workspace.mirror, workspace.workdir).catch(() => {});
      }
    }
    await rm(join(runDir, 'mcp.json'), { force: true }).catch(() => {});
    await removeAgentPid(runDir);
    removeIfEmpty(join(runDir, 'work'));
    removeIfEmpty(runDir);
    // The card's folder comes back under the same path for the next run of the card.
    const cardInUse = [...this.#runs.values()].some(
      (other) => other !== run && !other.done && other.cardId === run.cardId,
    );
    if (!cardInUse) removeIfEmpty(join(this.#dataDir, 'runs', `card-${run.cardId}`));

    // `cancel_failed` stays as it is: the stop reason would hide that the agent may still run.
    if (run.stopReason && !run.cancelFailed) {
      const status =
        run.stopReason === 'cancelled' || run.stopReason === 'timed_out'
          ? run.stopReason
          : 'failed';
      const exit_reason =
        outcome.exit_reason === 'stop_unconfirmed'
          ? outcome.exit_reason
          : // A fenced run says why it ended: the server notes it when the runner is back.
            run.stopReason === 'fenced'
            ? 'self_fenced'
            : run.stopReason;
      outcome = { ...outcome, status, exit_reason };
    }
    run.terminal?.stream.flush();
    if (run.omitted > 0) {
      this.#emit(run, systemLog('warn', 'log.events_omitted', { count: run.omitted }), true);
    }
    run.done = true;
    this.#report(run, 'finished', {
      type: 'finished',
      run_id: run.id,
      status: outcome.status,
      phase: run.phase,
      ...(outcome.retry_at ? { retry_at: outcome.retry_at } : {}),
      ...run.redactor.redactDeep({
        exit_reason: outcome.exit_reason,
        result: outcome.result,
        usage: outcome.usage,
        session_ref: outcome.session_ref,
      }),
    });
    this.#claim();
  }

  /** Forwards events until the executor ends; a hanging executor is given up after a cancel. */
  async #follow(
    run: ActiveRun,
    handle: RunHandle,
    limits: Assignment['limits'],
  ): Promise<RunOutcome> {
    const pump = async () => {
      for await (const event of handle.events) {
        run.asked.see(event);
        run.reported.see(event);
        this.#emit(run, event);
        if (event.type !== 'usage') continue;
        const usage = event.payload;
        // The server checks the same limits (HL-4); this stops the agent without waiting for it.
        if (limits.max_cost_usd != null && (usage.cost_usd ?? 0) > limits.max_cost_usd) {
          this.#stopRun(run, 'budget_exceeded');
        } else if (
          limits.max_tokens != null &&
          (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0) > limits.max_tokens
        ) {
          this.#stopRun(run, 'tokens_exceeded');
        } else if (limits.max_turns != null && (usage.turns ?? 0) > limits.max_turns) {
          this.#stopRun(run, 'turns_exceeded');
        }
      }
      return handle.wait();
    };
    let timer: NodeJS.Timeout | undefined;
    const gaveUp = new Promise<RunOutcome>((done) => {
      const arm = () => {
        timer = setTimeout(
          () =>
            done({
              status: 'cancelled',
              exit_reason: 'stop_unconfirmed',
              result: null,
              usage: null,
              session_ref: null,
            }),
          this.#options.cancelGraceMs ?? 30_000,
        );
      };
      if (run.abort.signal.aborted) arm();
      else run.abort.signal.addEventListener('abort', arm, { once: true });
    });
    try {
      const outcome = await Promise.race([pump(), gaveUp]);
      return run.abort.signal.aborted ? await this.#confirmGone(run, outcome) : outcome;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * After a cancel: reports the run as ended only when the agent's process group is provably gone
   * (`kill(-pgid, 0)` fails with ESRCH). Until then it warns once (`cancel_pending`), sends SIGKILL
   * to the group again and again with growing pauses, and gives up with `cancel_failed` after
   * the total window. Without a known process (executor without own process) there is nothing to
   * check.
   */
  async #confirmGone(run: ActiveRun, outcome: RunOutcome): Promise<RunOutcome> {
    const pgid = run.agentPid;
    // Without a process to check, a `stop_unconfirmed` outcome stays as it is.
    if (pgid === null || process.platform === 'win32') return outcome;
    const alive = this.#options.groupAlive ?? ((id: number) => exists(id, true));
    // A gone group is the proof that was missing when the executor itself never answered.
    const gone: RunOutcome =
      outcome.exit_reason === 'stop_unconfirmed' ? { ...outcome, exit_reason: null } : outcome;
    if (!alive(pgid)) return gone;

    const total =
      this.#options.cancelTimeoutMs ??
      Number(readEnv(process.env, 'CANCEL_TIMEOUT_SECONDS') || 60) * 1000;
    const deadline = Date.now() + (Number.isFinite(total) && total > 0 ? total : 60_000);
    this.#emit(run, systemLog('warn', 'log.cancel_pending', { group: pgid }));
    let pause = this.#options.cancelRetryMs ?? 500;
    while (Date.now() < deadline) {
      try {
        process.kill(-pgid, 'SIGKILL');
      } catch {
        // ESRCH: gone; other errors are caught by the check below.
      }
      await new Promise((done) =>
        setTimeout(done, Math.min(pause, Math.max(1, deadline - Date.now()))),
      );
      if (!alive(pgid)) return gone;
      pause = Math.min(pause * 2, 5_000);
    }
    run.cancelFailed = true;
    this.#emit(run, systemLog('error', 'log.cancel_failed', { group: pgid }));
    this.#log(
      'error',
      `Lauf ${run.id}: Prozessgruppe ${pgid} lässt sich nicht beenden (cancel_failed).`,
    );
    return {
      status: 'failed',
      exit_reason: 'cancel_failed',
      result: null,
      usage: null,
      session_ref: null,
    };
  }

  /** The files of the card for the agent; only runs with a repository have file tools for them. */
  async #stageAttachments(
    run: ActiveRun,
    assignment: Assignment,
    workspace: Workspace | null,
  ): Promise<string[]> {
    const files = assignment.attachments ?? [];
    if (!files.length) return [];
    const log = (level: 'info' | 'warn', code: SystemCode, params?: Record<string, SystemParam>) =>
      this.#emit(run, systemLog(level, code, params));
    if (!workspace) {
      log('info', 'log.attachments_need_repo');
      return [];
    }
    const paths = await stageAttachments({
      dataDir: this.#dataDir,
      workdir: workspace.workdir,
      branch: workspace.branch,
      files,
      download: async (file) => {
        const fetchAttachment = this.#connection?.fetchAttachment;
        if (!fetchAttachment) throw new SystemError('log.no_connection');
        return fetchAttachment(run.id, file.id, run.epoch, run.abort.signal);
      },
      warn: (message, text) =>
        this.#emit(
          run,
          text
            ? systemLog('warn', text.code, text.params)
            : { type: 'log', payload: { level: 'warn', message } },
        ),
    });
    run.abort.signal.throwIfAborted();
    if (paths.length) log('info', 'log.attachments_staged', { count: paths.length });
    return paths;
  }

  /** `setup_command` of the project (PLAN 6.5 step 2), without the run's secrets. */
  async #setup(
    run: ActiveRun,
    command: string,
    cwd: string,
    temp: Record<string, string>,
  ): Promise<void> {
    this.#emit(run, systemLog('info', 'log.setup', { command }));
    const result = await exec(command, [], {
      cwd,
      env: { ...agentEnv(process.env), ...temp },
      shell: true,
      signal: run.abort.signal,
      timeoutMs: SETUP_TIMEOUT_MS,
    });
    if (result.code !== 0) {
      const output = `${result.stdout}\n${result.stderr}`.trim().slice(-4000);
      throw new SystemError('log.setup_failed', { code: String(result.code), output });
    }
  }
}
