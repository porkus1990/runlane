import type { AppContext } from '../context.ts';
import { runSummary } from './common.ts';
import { createRepositories } from '@runlane/db';
import { type JsonRecord, type Run, type RunEventData, type RunEventRecord } from '@runlane/shared';
import { cardRef } from '../board/common.ts';
import { checkedEvent } from './system-texts.ts';

type EventListener = (event: RunEventRecord) => void;

/** Writes the transcript of runs and tells everyone who listens. */
export class RunJournal {
  #ctx: AppContext;
  #listeners = new Map<string, Set<EventListener>>();

  constructor(ctx: AppContext) {
    this.#ctx = ctx;
  }

  events(runId: string, after = -1): RunEventRecord[] {
    return this.#ctx.repos.runEvents.listByRun(runId, after);
  }

  /** Live events of one run, for the SSE stream. */
  subscribe(runId: string, listener: EventListener): () => void {
    let set = this.#listeners.get(runId);
    if (!set) this.#listeners.set(runId, (set = new Set()));
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0 && this.#listeners.get(runId) === set) this.#listeners.delete(runId);
    };
  }

  store(run: Run, event: RunEventData, seq?: number): void {
    const clean = checkedEvent(this.#ctx.redactor.redactDeep(event));
    const record = this.#ctx.db.transaction((tx) => {
      const { runEvents } = createRepositories(tx);
      return runEvents.create({
        run_id: run.id,
        seq: seq ?? runEvents.nextSeq(run.id),
        type: clean.type,
        payload: clean.payload as JsonRecord,
      });
    });
    this.#ctx.events.defer(() => {
      for (const listener of this.#listeners.get(run.id) ?? []) listener(record);
    });
  }

  /** `run.updated` on the global stream; the prompt is left out. */
  publish(run: Run): void {
    const card = this.#ctx.repos.cards.get(run.card_id);
    if (!card) return;
    const project = this.#ctx.repos.projects.get(card.project_id)!;
    this.#ctx.events.publish({
      type: 'run.updated',
      project_id: project.id,
      data: { run: runSummary(run), card_ref: cardRef(project, card) },
    });
  }
}
