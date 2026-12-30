/**
 * The scheduler (AP 4.1, PLAN 7.3). Every scheduled card owns one `card.schedule` job whose `run_at`
 * is the next occurrence, so a missed one is still there after a restart. `tick` brings the jobs in
 * line with the cards and then handles the due ones.
 */
import { commissionOccurrence } from '../automation/service.ts';
import { active, getPolicy, guard, hash } from '../automation/store.ts';
import { atomically } from '../runs/transitions.ts';
import type { ErrLog } from '../log.ts';
import {
  DEFAULT_MAX_OPEN_CHILDREN,
  DEFAULT_SCHEDULE_OVERLAP,
  isFinalStatus,
  type Card,
  type Column,
  type Job,
  type Schedule,
} from '@runlane/shared';
import { createCard, moveCard, updateCard } from '../board/cards.ts';
import { addSystemComment } from '../board/system-comments.ts';
import type { SystemCode, SystemParam } from '@runlane/shared';
import { cardRef } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { runService } from '../runs/service.ts';
import { requestTrigger } from '../runs/triggers.ts';
import { latestRun, nextRun, wallTime, type CronSchedule } from './cron.ts';

export const SCHEDULE_JOB = 'card.schedule';
/** Own setting key: make up for occurrences missed while the server was off. */
export const CATCH_UP_KEY = 'schedule_catch_up';
/** Later than this counts as missed. */
export const LATE_MS = 5 * 60_000;

export function catchUp(ctx: AppContext): boolean {
  return ctx.repos.settings.findByKey(CATCH_UP_KEY)?.value !== false;
}

export class Scheduler {
  #ctx: AppContext;
  log: ErrLog = () => {};

  constructor(ctx: AppContext) {
    this.#ctx = ctx;
  }

  tick(now = new Date()): void {
    this.sync(now);
    for (const job of this.#ctx.repos.jobs.listByType(SCHEDULE_JOB)) {
      if (Date.parse(job.run_at) > now.getTime()) continue;
      try {
        atomically(this.#ctx, () => this.#fire(job, now));
      } catch (error) {
        this.log('Zeitplan fehlgeschlagen', error);
      }
    }
  }

  /** Creates, renews and removes jobs after cards or their schedules changed. */
  sync(now = new Date()): void {
    const { repos } = this.#ctx;
    const archived = new Set(
      repos.projects
        .list()
        .filter((p) => p.archived)
        .map((p) => p.id),
    );
    const wanted = new Map(
      repos.cards
        .listScheduled()
        .filter((card) => card.schedule && !archived.has(card.project_id))
        .map((card) => [card.id, card.schedule!]),
    );
    for (const job of repos.jobs.listByType(SCHEDULE_JOB)) {
      const id = job.payload['card_id'] as string;
      const schedule = wanted.get(id);
      if (schedule && job.payload['schedule'] === JSON.stringify(schedule)) wanted.delete(id);
      else repos.jobs.delete(job.id);
    }
    for (const [card_id, schedule] of wanted) {
      try {
        const due = 'at' in schedule ? new Date(schedule.at) : nextRun(schedule, now);
        if (!due) continue;
        repos.jobs.create({
          type: SCHEDULE_JOB,
          run_at: due.toISOString(),
          payload: { card_id, schedule: JSON.stringify(schedule) },
        });
      } catch (error) {
        // Stored before validation existed, or written directly: one card must not stop the rest.
        this.log(`Zeitplan der Karte ${card_id} ist ungültig`, error);
      }
    }
  }

  /** Commit cursor, card, event and mandate together, or replay the unchanged job. */
  #fire(job: Job, now: Date): void {
    const { repos } = this.#ctx;
    const card = repos.cards.get(job.payload['card_id'] as string)!;
    const schedule = card.schedule as Schedule;
    const m = repos.automation.byCard(card.id);
    // Holding the cursor preserves the missed-occurrence policy on resume.
    if (
      m &&
      active(m.intent) &&
      (!m.intent.series || guard(this.#ctx, m, card, getPolicy(this.#ctx, card.project_id)))
    )
      return;
    if ('at' in schedule) {
      repos.jobs.delete(job.id);
      this.#startOnce(card, new Date(schedule.at), now);
      return;
    }
    // However many occurrences were missed, only the latest one counts.
    const occurrence = latestRun(schedule, now);
    const next = nextRun(schedule, now);
    if (next) repos.jobs.update(job.id, { run_at: next.toISOString() });
    else repos.jobs.delete(job.id);
    if (!occurrence || occurrence.getTime() < Date.parse(job.run_at)) return;
    if (this.#skip(card, occurrence, now, schedule.tz)) return;
    const blocked = this.#overlap(card, schedule);
    if (blocked) {
      this.#skipped(card, occurrence, blocked.reason, blocked.open);
      return;
    }
    const managed = !!m?.intent.series && active(m.intent);
    if (
      managed &&
      repos.automation.operation('occurrence:' + hash([card.id, occurrence.toISOString()]))
    )
      return;
    this.#startChild(card, schedule, occurrence, managed);
  }

  /** Why the occurrence must not start another child (HL-3), or null. Missing fields mean `skip` and 3. */
  #overlap(template: Card, schedule: CronSchedule): { reason: string; open: number } | null {
    const policy = schedule.overlap ?? DEFAULT_SCHEDULE_OVERLAP;
    const limit = schedule.max_open_children ?? DEFAULT_MAX_OPEN_CHILDREN;
    const runs = this.#openChildRuns(template);
    const open = runs.length;
    if (policy === 'skip' && open > 0) return { reason: 'child_open', open };
    if (policy === 'queue' && runs.some((run) => run.status === 'queued')) {
      return { reason: 'child_waiting', open };
    }
    if (open >= limit) return { reason: 'max_open_children', open };
    return null;
  }

  /** Open runs (queued, working, parked) of the non-archived children this template created. */
  #openChildRuns(template: Card) {
    const { repos } = this.#ctx;
    const prefix = repos.projects.get(template.project_id)!.slug.toUpperCase() + '-';
    const numbers = new Set<number>();
    for (const event of repos.cardEvents.listByCard(template.id)) {
      const ref = event.type === 'schedule_child' ? event.payload['ref'] : undefined;
      if (typeof ref === 'string' && ref.startsWith(prefix))
        numbers.add(Number(ref.slice(prefix.length)));
    }
    const runs = [];
    for (const number of numbers) {
      const child = repos.cards.findByNumber(template.project_id, number);
      if (!child || child.archived) continue;
      const run = repos.runs.listByCard(child.id).find((r) => !isFinalStatus(r.status));
      if (run) runs.push(run);
      else {
        const order = repos.automation.byCard(child.id);
        if (order && active(order.intent)) runs.push({ status: 'queued' });
      }
    }
    return runs;
  }

  /** No project text in the entry: only the reason and counts. */
  #skipped(card: Card, occurrence: Date, reason: string, open: number): void {
    this.#event(card, 'schedule_skipped', { occurrence: occurrence.toISOString(), reason, open });
    this.#ctx.repos.auditLog.create({
      actor: 'system',
      action: 'schedule.skipped',
      target: card.id,
      details: { reason, open },
    });
  }

  #skip(card: Card, occurrence: Date, now: Date, tz: string): boolean {
    if (now.getTime() - occurrence.getTime() <= LATE_MS || catchUp(this.#ctx)) return false;
    this.#note(card, 'schedule.missed', { time: this.#format(occurrence, tz) });
    this.#event(card, 'schedule_missed', { occurrence: occurrence.toISOString() });
    return true;
  }

  /** A one-off card is treated as if it were moved into an execution column. */
  #startOnce(card: Card, at: Date, now: Date): void {
    const ctx = this.#ctx;
    const tz = ctx.repos.settings.getValue('timezone');
    // The schedule is spent; it also has to be gone before the card enters the column.
    updateCard(ctx, card.id, { schedule: null }, 'system');
    if (this.#skip(card, at, now, tz)) return;
    this.#event(card, 'schedule_fired', { occurrence: at.toISOString() });
    const column = this.#column(card);
    if (!column) return;
    if (runService(ctx).openRun(card.id)) {
      this.#note(card, 'schedule.busy');
    } else if (card.column_id === column.id) {
      requestTrigger(ctx, card.id, column.id, 'system');
    } else {
      moveCard(ctx, card.id, { column_id: column.id }, 'system');
    }
  }

  /** A recurring card stays as template; each occurrence gets its own card that runs. */
  #startChild(template: Card, schedule: CronSchedule, occurrence: Date, managed: boolean): void {
    const ctx = this.#ctx;
    const column = managed ? ctx.repos.columns.get(template.column_id) : this.#column(template);
    if (!column) return;
    const project = ctx.repos.projects.get(template.project_id)!;
    const when = this.#format(occurrence, schedule.tz);
    // The time is only needed if the schedule runs more than once on that day.
    const day = (date: Date | null) =>
      date && JSON.stringify({ ...wallTime(date, schedule.tz), hour: 0, minute: 0 });
    const often =
      day(nextRun(schedule, occurrence)) === day(occurrence) ||
      day(latestRun(schedule, new Date(occurrence.getTime() - 60_000))) === day(occurrence);
    const suffix = ` (${often ? when : when.split(' ')[0]})`;
    const child = createCard(
      ctx,
      project,
      {
        column_id: column.id,
        title: `${template.title.slice(0, 300 - suffix.length)}${suffix}`,
        body: template.body,
        kind: template.kind,
        custom_kind: template.custom_kind,
        fields: template.fields,
        priority: template.priority,
        labels: template.labels,
        // Someone who lost their access must not keep the occurrences from being created.
        assignee: assigneeWithAccess(ctx, template),
        agent_config: template.agent_config,
        acceptance: template.acceptance,
        depends_on: template.depends_on,
      },
      'system',
    );
    const occurred = occurrence.toISOString();
    if (managed) commissionOccurrence(ctx, template, child, occurred);
    this.#event(template, 'schedule_child', { occurrence: occurred, ref: child.ref });
    this.#event(child, 'schedule_from', {
      occurrence: occurred,
      ref: cardRef(project, template),
    });
  }

  /** The column whose trigger starts this card; its own one if it already is such a column. */
  #column(card: Card): Column | null {
    const starting = this.#ctx.repos.columns
      .listByProject(card.project_id)
      .filter(
        ({ trigger }) =>
          trigger?.on_enter === 'start_run' &&
          (!trigger.only_kinds || trigger.only_kinds.includes(card.kind)),
      );
    const column =
      starting.find((c) => c.id === card.column_id) ??
      starting.find((c) => c.role === 'running') ??
      starting[0];
    if (!column) {
      this.#note(card, 'schedule.no_column');
    }
    return column ?? null;
  }

  /** `14.12.2026 08:00` */
  #format(date: Date, tz: string): string {
    const w = wallTime(date, tz);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(w.day)}.${pad(w.month)}.${w.year} ${pad(w.hour)}:${pad(w.minute)}`;
  }

  #note(card: Card, code: SystemCode, params?: Record<string, SystemParam>): void {
    addSystemComment(this.#ctx, card.id, code, params);
  }

  #event(card: Card, type: string, payload: Record<string, unknown>): void {
    this.#ctx.repos.cardEvents.create({ card_id: card.id, type, actor: 'system', payload });
  }
}

const schedulers = new WeakMap<AppContext, Scheduler>();
export function scheduler(ctx: AppContext): Scheduler {
  let found = schedulers.get(ctx);
  if (!found) schedulers.set(ctx, (found = new Scheduler(ctx)));
  return found;
}

function assigneeWithAccess(ctx: AppContext, card: Card): string | null {
  const user = card.assignee?.startsWith('user:') ? card.assignee.slice('user:'.length) : null;
  if (user && !ctx.repos.access.hasProjectAccess(user, card.project_id)) return null;
  return card.assignee;
}
