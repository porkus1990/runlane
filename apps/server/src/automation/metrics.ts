import type { AppContext } from '../context.ts';

/** Keep the decision at completion. A later edit must not change earlier outcomes. */
export function unattended(ctx: AppContext, runId: string) {
  const operation = ctx.repos.automation.operation('run:' + runId);
  if (!operation) return false;
  const started = ctx.db.$client
    .prepare('select min(created_at) as stamp from work_operations where root_id=?')
    .get(operation.root_id) as { stamp: string };
  const manual = ctx.db.$client
    .prepare(
      `select 1 from work_operations op
 where op.root_id=? and op.run_id is not null and (
 exists(select 1 from approvals a where a.run_id=op.run_id and a.decided_by like 'user:%') or
 exists(select 1 from card_comments c where c.card_id=op.card_id and c.kind='answer' and c.author like 'user:%' and c.created_at>=?) or
 exists(select 1 from card_events e where e.card_id=op.card_id and e.actor like 'user:%' and e.type in ('moved','accepted','automation.pause','automation.resume','automation.retry','updated') and e.created_at>=?)
 ) limit 1`,
    )
    .get(operation.root_id, started.stamp, started.stamp);
  if (manual) return false;
  return ctx.repos.automation
    .spending(operation.root_id)
    .every(
      (op) =>
        !op.run_id || !ctx.repos.plans.attemptForRun(op.run_id)?.accepted_by?.startsWith('user:'),
    );
}

// Only server-defined categories leave the database. No card ids, users, project
// names, source payloads or free text ever become Prometheus labels.
export function automationMetrics(ctx: AppContext) {
  const db = ctx.db.$client;
  const intents = db
    .prepare(
      `select json_extract(intent,'$.state') as state,
 json_extract(intent,'$.reason') as reason, due,
 coalesce(json_extract(intent,'$.since'),created_at) as since from work_intents`,
    )
    .all() as { state: string; reason: string; due: string | null; since: string }[];
  const statuses = [
    'observed',
    'waiting',
    'paused',
    'queued',
    'running',
    'decision',
    'review',
    'done',
    'revoked',
  ];
  const buckets = [
    'offline',
    'busy',
    'dependency',
    'budget',
    'children',
    'paused',
    'question',
    'approval',
    'other',
  ];
  const cost = db
    .prepare(
      `select coalesce(sum(case when r.status in ('queued','claimed','preparing','running','needs_input','awaiting_approval') then o.reserved else 0 end),0) as pending,
 coalesce(sum(case when r.status in ('succeeded','failed','timed_out','cancelled') then json_extract(r.usage,'$.cost_usd') else 0 end),0) as spent
 from work_operations o join runs r on r.id=o.run_id`,
    )
    .get() as { pending: number; spent: number };
  const events = db
    .prepare(
      `select count(*) as manual from card_events e join work_intents w on w.card_id=e.card_id
 where e.type='moved' and e.actor like 'user:%' and e.created_at>=w.created_at`,
    )
    .get() as { manual: number };
  const history = db
    .prepare(
      `select count(*) as completed,coalesce(sum(json_extract(e.payload,'$.unattended')),0) as unattended
    from card_events e join work_intents w on e.card_id=w.card_id
    where e.type='automation.status' and json_extract(e.payload,'$.state')='done'`,
    )
    .get() as { completed: number; unattended: number };
  const approvals = db
    .prepare(
      `select count(*) as decisions from work_operations o join approvals a on a.run_id=o.run_id where a.decided_by like 'user:%'`,
    )
    .get() as { decisions: number };
  const now = Date.now();
  const active = intents.filter(
    (v) => !['observed', 'done', 'revoked', 'paused'].includes(v.state),
  );
  const lines = [
    'runlane_automation_manual_moves ' + events.manual,
    'runlane_automation_personal_decisions ' + approvals.decisions,
    'runlane_automation_completions ' + history.completed,
    'runlane_automation_unattended_completions ' + history.unattended,
    'runlane_automation_overdue ' +
      active.filter((v) => !v.due || Date.parse(v.due) < now - 60000).length,
    'runlane_automation_reserved_usd ' + cost.pending / 1e6,
    'runlane_automation_reported_usd ' + cost.spent,
  ];
  for (const s of statuses)
    lines.push(
      'runlane_automation_orders{state="' + s + '"} ' + intents.filter((x) => x.state === s).length,
    );
  for (const b of buckets) {
    const oldest = active
      .filter(
        (v) =>
          v.state !== 'running' && (b === 'other' ? !buckets.includes(v.reason) : v.reason === b),
      )
      .reduce((start, row) => Math.min(start, Date.parse(row.since)), now);
    lines.push(
      'runlane_automation_oldest_wait_seconds{reason="' +
        b +
        '"} ' +
        Math.floor((now - oldest) / 1000),
    );
  }
  return lines.join('\n') + '\n';
}
