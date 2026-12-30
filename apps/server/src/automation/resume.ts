/**
 * In a project that works by itself a run that broke off does not wait for a person: the agent goes
 * on in the same branch and session, checks what it already did and finishes the task.
 */
import { foreignText } from '@runlane/prompts';
import type { Card, Run } from '@runlane/shared';
import type { AutomationPolicy } from '@runlane/shared/automation';
import type { AppContext } from '../context.ts';
import { confirmByStart, SHELL_TOOL, unresolved } from '../runs/external.ts';
import { runService } from '../runs/service.ts';
import { guard, standing, type Mandate } from './store.ts';

/** Broke off without a word of the agent about the task; limits of the owner are not among them. */
const BROKEN_OFF = new Set(['publish_failed', 'external_unknown', 'runner_lost', 'network_error']);
const ROUNDS = 2;
/** A usage limit is nobody's mistake; this only stops a provider that never lets go. */
const LIMIT_ROUNDS = 20;
const LIMIT_PAUSE_MS = 15 * 60_000;

/** Whether the standing order may go on after `run`; also asked for the notice about a limit. */
export function resumes(
  ctx: AppContext,
  m: Mandate,
  card: Card,
  run: Run,
  p: AutomationPolicy,
): boolean {
  const limited = run.exit_reason === 'usage_limit';
  if (
    run.status !== 'failed' ||
    !(limited || BROKEN_OFF.has(run.exit_reason ?? '')) ||
    m.origin === 'plan' ||
    m.origin === 'source' ||
    m.intent.run_id !== run.id ||
    !standing(p) ||
    guard(ctx, m, card, p)
  )
    return false;
  const events = ctx.repos.cardEvents.listByCard(card.id);
  // What a plugin did outside, such as a sent message, is never repeated on a guess.
  if (unresolved(events).some((e) => e.payload.tool !== SHELL_TOOL)) return false;
  const since = events.findLast((e) => e.type === 'automation.commissioned')?.created_at ?? '';
  const same = ctx.repos.runs
    .listByCard(card.id)
    .filter(
      (r) =>
        r.created_at >= since &&
        r.status === 'failed' &&
        (limited ? r.exit_reason === 'usage_limit' : BROKEN_OFF.has(r.exit_reason ?? '')),
    );
  return same.length <= (limited ? LIMIT_ROUNDS : ROUNDS);
}

function lastError(ctx: AppContext, run: Run): string {
  const event = ctx.repos.runEvents
    .listByRun(run.id)
    .findLast((e) => e.type === 'log' && e.payload.level === 'error');
  return typeof event?.payload.message === 'string' ? event.payload.message.slice(-2000) : '';
}

function feedback(ctx: AppContext, run: Run): string {
  if (run.exit_reason === 'publish_failed') {
    const error = lastError(ctx, run);
    return [
      'Deine Arbeit ist fertig, aber Runlane konnte den Branch nicht hochladen oder den Pull Request nicht öffnen. Behebe die Ursache im Branch und melde das Ergebnis erneut. Ändere keine Kontoeinstellungen und umgehe keinen Schutz.',
      /GH007|private email/i.test(error)
        ? 'GitHub lehnt private E-Mail-Adressen ab: Setze bei deinen noch nicht hochgeladenen Commits Autor und Committer auf die eingestellte Git-Identität (z. B. `git commit --amend --reset-author --no-edit`). Lass Commits, die schon auf GitHub liegen, unverändert.'
        : '',
      error ? foreignText(error) : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }
  return 'Dein letzter Lauf wurde unterbrochen, nicht wegen der Aufgabe. Sieh nach, was schon erledigt ist (`git status`, `git log`, offene Pull Requests), wiederhole nichts, was schon nach außen gegangen ist, und schließe die Aufgabe ab.';
}

/** Queues the run that goes on. Returns whether it did. */
export function resume(ctx: AppContext, m: Mandate, card: Card, p: AutomationPolicy): boolean {
  const run = m.intent.run_id ? ctx.repos.runs.get(m.intent.run_id) : undefined;
  if (!run || !resumes(ctx, m, card, run, p) || runService(ctx).openRun(card.id)) return false;
  let wait: { notBefore: string; limitedModel: string | null } | undefined;
  if (run.exit_reason === 'usage_limit') {
    const reset = ctx.repos.cardEvents
      .listByCard(card.id)
      .findLast((e) => e.type === 'usage_limit' && e.payload.run_id === run.id)?.payload.reset_at;
    const until =
      typeof reset === 'string'
        ? Date.parse(reset)
        : Date.parse(run.finished_at ?? run.created_at) + LIMIT_PAUSE_MS;
    if (until > Date.now())
      wait = { notBefore: new Date(until).toISOString(), limitedModel: run.model };
  }
  confirmByStart(ctx, card.id, m.owner, 'durch die Automatik fortgesetzt');
  runService(ctx).enqueue(card.id, {
    actor: 'system',
    parent: run,
    feedback: feedback(ctx, run),
    automaticRetry: true,
    ...wait,
  });
  return true;
}
