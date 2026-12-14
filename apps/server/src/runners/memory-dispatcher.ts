/** In-memory `Dispatcher` for tests; also a small reference for the rules of the interface. */
import { isFinalStatus, type Runner, type RunStatus } from '@werkbank/shared';
import type {
  Assignment,
  Dispatcher,
  RunArtifactMessage,
  RunEventMessage,
  RunFinishedMessage,
  RunWorkspaceMessage,
} from './dispatcher.ts';

export interface MemoryRun {
  assignment: Assignment;
  status: RunStatus;
  runnerId: string | null;
  events: Map<number, RunEventMessage['event']>;
  workspace: RunWorkspaceMessage | null;
  artifacts: RunArtifactMessage[];
  finished: RunFinishedMessage | null;
  exitReason: string | null;
}

export class MemoryDispatcher implements Dispatcher {
  readonly runs = new Map<string, MemoryRun>();

  enqueue(assignment: Assignment): MemoryRun {
    const run: MemoryRun = {
      assignment,
      status: 'queued',
      runnerId: null,
      events: new Map(),
      workspace: null,
      artifacts: [],
      finished: null,
      exitReason: null,
    };
    this.runs.set(assignment.run.id, run);
    return run;
  }

  async claim(runner: Runner): Promise<Assignment | null> {
    for (const run of this.runs.values()) {
      if (run.status !== 'queued') continue;
      if (!runner.capabilities.executors.includes(run.assignment.run.executor)) continue;
      const selector = run.assignment.card.agent_config.runner_selector;
      if (selector?.runner_id && selector.runner_id !== runner.id) continue;
      if (selector?.labels?.some((label) => !runner.capabilities.labels.includes(label))) continue;
      run.status = 'claimed';
      run.runnerId = runner.id;
      return run.assignment;
    }
    return null;
  }

  async workspace(runnerId: string, message: RunWorkspaceMessage): Promise<void> {
    const run = this.#own(runnerId, message.run_id);
    if (run) run.workspace = message;
  }

  async event(runnerId: string, message: RunEventMessage): Promise<void> {
    const run = this.#own(runnerId, message.run_id);
    if (!run || run.events.has(message.seq) || isFinalStatus(run.status)) return;
    run.events.set(message.seq, message.event);
    if (message.event.type === 'status') run.status = message.event.payload.status;
  }

  async artifact(runnerId: string, message: RunArtifactMessage): Promise<void> {
    this.#own(runnerId, message.run_id)?.artifacts.push(message);
  }

  async finished(runnerId: string, message: RunFinishedMessage): Promise<void> {
    const run = this.#own(runnerId, message.run_id);
    if (!run || isFinalStatus(run.status)) return;
    run.status = message.status;
    run.exitReason = message.exit_reason;
    run.finished = message;
  }

  /** The server side of "cancel"; also tell the hub with `hub.cancel(runId)`. */
  cancel(runId: string): void {
    const run = this.runs.get(runId);
    if (run && !isFinalStatus(run.status)) run.status = 'cancelled';
  }

  async reconcile(runnerId: string, runningRuns: string[]): Promise<{ cancel: string[] }> {
    for (const [id, run] of this.runs) {
      if (run.runnerId === runnerId && !runningRuns.includes(id)) this.#lose(run);
    }
    const cancel = runningRuns.filter((id) => {
      const run = this.#own(runnerId, id);
      return !run || isFinalStatus(run.status);
    });
    return { cancel };
  }

  async runnerLost(runnerId: string): Promise<void> {
    for (const run of this.runs.values()) if (run.runnerId === runnerId) this.#lose(run);
  }

  messages(runId: string): string[] {
    return [...(this.runs.get(runId)?.events.values() ?? [])].flatMap((event) =>
      event.type === 'message' ? [event.payload.text] : [],
    );
  }

  #lose(run: MemoryRun): void {
    if (isFinalStatus(run.status)) return;
    run.status = 'failed';
    run.exitReason = 'runner_lost';
  }

  #own(runnerId: string, runId: string): MemoryRun | undefined {
    const run = this.runs.get(runId);
    return run?.runnerId === runnerId ? run : undefined;
  }
}
