/**
 * The scheduler (AP 4.1, PLAN 7.3). Every scheduled card owns one `card.schedule` job whose `run_at`
 * is the next occurrence, so a missed one is still there after a restart. `tick` brings the jobs in
 * line with the cards and then handles the due ones.
 */
import type { Card, Column, Job, Schedule } from '@werkbank/shared';
import { addComment, createCard, moveCard, updateCard } from '../board/cards.ts';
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
  return ctx.repos.settings.list().find((s) => s.key === CATCH_UP_KEY)?.value !== false;
}

export class Scheduler {
  #ctx: AppContext;
  log: (message: string) => void = () => {};

  constructor(ctx: AppContext) {
    this.#ctx = ctx;
  }

  tick(now = new Date()): void {
    this.sync(now);
    for (const job of this.#ctx.repos.jobs.listByType(SCHEDULE_JOB)) {
      if (Date.parse(job.run_at) > now.getTime()) continue;
      try {
        this.#fire(job, now);
      } catch (error) {
        this.log(`Zeitplan fehlgeschlagen: ${this.#ctx.redactor.redact((error as Error).message)}`);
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
        .search({ archived: false })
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
        this.log(`Zeitplan der Karte ${card_id} ist ungültig: ${(error as Error).message}`);
      }
    }
  }

  /** The job is moved on or removed first: after a crash an occurrence is lost, never doubled. */
  #fire(job: Job, now: Date): void {
    const { repos } = this.#ctx;
    const card = repos.cards.get(job.payload['card_id'] as string)!;
    const schedule = card.schedule as Schedule;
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
    this.#startChild(card, schedule, occurrence);
  }

  #skip(card: Card, occurrence: Date, now: Date, tz: string): boolean {
    if (now.getTime() - occurrence.getTime() <= LATE_MS || catchUp(this.#ctx)) return false;
    this.#note(card, `Termin ${this.#format(occurrence, tz)} verpasst und nicht nachgeholt.`);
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
      this.#note(card, 'Termin übersprungen: Für diese Karte läuft schon ein Lauf.');
    } else if (card.column_id === column.id) {
      requestTrigger(ctx, card.id, column.id, 'system');
    } else {
      moveCard(ctx, card.id, { column_id: column.id }, 'system');
    }
  }

  /** A recurring card stays as template; each occurrence gets its own card that runs. */
  #startChild(template: Card, schedule: CronSchedule, occurrence: Date): void {
    const ctx = this.#ctx;
    const column = this.#column(template);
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
        assignee: template.assignee,
        agent_config: template.agent_config,
        acceptance: template.acceptance,
        depends_on: template.depends_on,
      },
      'system',
    );
    const occurred = occurrence.toISOString();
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
      this.#note(card, 'Termin erreicht, aber keine Spalte startet Läufe für diesen Kartentyp.');
    }
    return column ?? null;
  }

  /** `14.12.2026 08:00` */
  #format(date: Date, tz: string): string {
    const w = wallTime(date, tz);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(w.day)}.${pad(w.month)}.${w.year} ${pad(w.hour)}:${pad(w.minute)}`;
  }

  #note(card: Card, body: string): void {
    addComment(this.#ctx, card.id, { body, kind: 'comment' }, 'system');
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
