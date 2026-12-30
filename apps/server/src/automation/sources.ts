import { classificationView } from './classification.ts';
import { feedbackState } from './feedback.ts';
/** Source authorisation is separate from sync and never comes from imported text. */
import { alreadyCommissioned, importedEvidence } from './source-evidence.ts';
import { randomUUID } from 'node:crypto';
import { idSchema, type Actor, type Card } from '@runlane/shared';
import { automationPolicySchema } from '@runlane/shared/automation';
import { z } from 'zod';
import { createCard } from '../board/cards.ts';
import { sentryId, storedSentryTarget } from '../connections/sentry.ts';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';
import { client, denied, digest, revision, stale } from '../flows/http.ts';
import { linkFor } from '../flows/links.ts';
import { readSentry, sentrySnapshot } from '../flows/sentry.ts';
import { ISSUE_SYNC_ACTOR } from '../issues/actor.ts';
import { GONE_MARK } from '../sync/engine/leads.ts';
type Commission = (
  ctx: AppContext,
  cardId: string,
  approvedBy: Actor,
  policyVersion: number,
) => boolean;

const watchKey = (project: string) => 'automation.sentry.' + project;
const MAX_WATCHES = 20;
const POLL = 5 * 60_000;
const MAX_AGE = 24 * 60 * 60_000;

export const sentryWatchInput = z.strictObject({
  policy_version: z.number().int().positive(),
  check_name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[^[\]\n\r]+$/)
    .optional(),
  connection_id: idSchema,
  group_id: sentryId,
  release: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._+@:-]{0,199}$/),
  deployed_at: z.iso.datetime({ offset: true }),
});

const stored = sentryWatchInput.extend({
  id: z.uuid(),
  stamp: z.string(),
  destination: z.string(),
  activated_at: z.number(),
  owner: z.string(),
  snapshot: sentrySnapshot,
  last_seen: z.string(),
  next_at: z.number(),
  state: z.enum(['watching', 'commissioned', 'pending', 'error', 'blocked']),
  card_id: idSchema.nullable(),
  signature: z.string().nullable(),
});

type Watch = z.infer<typeof stored>;
const config = z.object({
  watches: z.array(stored).max(MAX_WATCHES),
  // Only an opaque key remains on withdrawal. Rebinding may not repeat a release.
  used: z.array(z.string()),
});
function state(ctx: AppContext, project: string) {
  const row = ctx.repos.settings.findByKey(watchKey(project));
  if (!row) return { watches: [] as Watch[], used: [] as string[] };
  const parsed = config.safeParse(row.value);
  if (!parsed.success) throw stale();
  return parsed.data;
}

function allowed(ctx: AppContext, project: string, owner: Actor, version: number) {
  const policy = automationPolicySchema.safeParse(
    ctx.repos.automation.policies.get(project)?.policy,
  ).data;
  if (!policy) return false;
  const user = owner.startsWith('user:') ? ctx.repos.users.get(owner.slice(5)) : undefined;
  return (
    !!user &&
    user.role === 'owner' &&
    !user.deleted_at &&
    !user.must_change_password &&
    !ctx.repos.access.identity(user.id)?.disabled &&
    !ctx.repos.settings.getValue('automation_paused') &&
    ctx.repos.projects.get(project)?.archived === false &&
    policy.version === version &&
    policy.allow_sources &&
    (policy.mode === 'auto' || policy.mode === 'pr') &&
    !policy.paused &&
    policy.budget_usd !== 0 &&
    (!policy.valid_until || Date.parse(policy.valid_until) > Date.now()) &&
    !!policy.repo_id &&
    ctx.repos.projectRepos.get(policy.repo_id)?.project_id === project
  );
}
function bound(ctx: AppContext, project: string, id: string) {
  const conn = ctx.repos.connections.get(id);
  return (
    conn?.type === 'sentry' &&
    conn.status !== 'error' &&
    !!conn.secret_ref &&
    storedSentryTarget(conn.config)?.project === project
  );
}
// Existing project repositories may be edited in place. A stable repository ID
// alone is not consent to switch the destination of a future order.
function destination(ctx: AppContext, project: string) {
  const policy = ctx.repos.automation.policies.get(project)?.policy;
  const repo = policy?.repo_id ? ctx.repos.projectRepos.get(policy.repo_id) : null;
  const target = ctx.repos.projects.get(project);
  return digest([policy, repo, target?.defaults, target?.rules]);
}
function active(ctx: AppContext, project: string, w: Watch) {
  return (
    allowed(ctx, project, w.owner, w.policy_version) &&
    destination(ctx, project) === w.destination &&
    bound(ctx, project, w.connection_id) &&
    revision(ctx, w.connection_id) === w.stamp
  );
}

function signature(c: Card) {
  // Deliberately omit board position and run output. Nothing a label or a title
  // says can confer execution rights. A changed input needs a new, explicit order.
  return digest([
    c.id,
    c.project_id,
    c.kind,
    c.title,
    c.body,
    c.acceptance,
    c.agent_config,
    c.external_ref,
    c.labels,
    c.fields,
    c.depends_on,
    c.schedule,
    c.custom_kind,
  ]);
}

/** A trusted request must be ours, exactly as commissioned, with a still-current binding. */
export function isSourceMandateCurrent(ctx: AppContext, card: Card): boolean {
  if (
    card.external_ref?.provider !== 'sentry' ||
    card.external_ref.type !== 'regression' ||
    card.archived
  )
    return false;
  const w = state(ctx, card.project_id).watches.find((w) => w.card_id === card.id);
  return (
    !!w &&
    (w.state === 'pending' || w.state === 'commissioned') &&
    active(ctx, card.project_id, w) &&
    w.signature === signature(card)
  );
}

/** Guard every assignment, including an explicit mandate on a linked card. An
 * unresolved change in a source blocks automatic use of the previous revision. */
export function sourceGuard(ctx: AppContext, card: Card): boolean {
  if (card.archived || alreadyCommissioned(ctx, card)) return false;
  const ref = card.external_ref;
  if (ref?.provider === 'sentry' && ref.type === 'regression' && !isSourceMandateCurrent(ctx, card))
    return false;
  const link = linkFor(ctx, card.id);
  if (link) {
    const row = ctx.repos.connections.get(link.connection);
    if (!row?.secret_ref || row.status === 'error' || link.stamp !== revision(ctx, link.connection))
      return false;
  }
  const items = ctx.repos.syncItems.listByCard(card.id);
  if (
    ref?.provider === 'sync' &&
    !items.some((item) => item.link_id === ref['link_id'] && item.external_id === ref.id)
  )
    return false;
  for (const item of items) {
    const sync = ctx.repos.syncLinks.get(item.link_id);
    if (
      !sync ||
      sync.project_id !== card.project_id ||
      sync.status !== 'active' ||
      ctx.repos.syncSources.get(sync.source_id)?.status !== 'active' ||
      item.base_hashes[GONE_MARK] === '1'
    )
      return false;
    if (
      ctx.repos.syncConflicts
        .listByItem(item.id)
        // Runlane leads: a text that differs at the source does not stop the work on the card.
        .some((c) => c.state === 'open' && c.field === 'deleted')
    )
      return false;
  }
  return true;
}

const receipt = (scope: string, group: string, release: string) => digest([scope, group, release]);
function publicWatch(ctx: AppContext, project: string, w: Watch) {
  const {
    id,
    connection_id,
    group_id,
    release,
    deployed_at,
    policy_version,
    last_seen,
    card_id,
    check_name,
  } = w;
  return {
    id,
    connection_id,
    group_id,
    release,
    deployed_at,
    policy_version,
    last_seen,
    card_id,
    check_name,
    state: active(ctx, project, w) ? w.state : 'blocked',
  };
}

export function sentryStatus(ctx: AppContext, project: string) {
  const connections = ctx.repos.connections
    .listByType('sentry')
    .filter((c) => bound(ctx, project, c.id))
    .map(({ id, name }) => ({ id, name }));
  return {
    connections,
    watches: state(ctx, project).watches.map((w) => publicWatch(ctx, project, w)),
  };
}
async function read(ctx: AppContext, project: string, owner: Actor, id: string, group: string) {
  if (!bound(ctx, project, id)) throw notFound();
  const c = client(ctx, id, owner);
  const item = await readSentry(c, group, project);
  c.fresh();
  if (Date.parse(item.version) > Date.now()) throw stale();
  return { item, stamp: c.stamp };
}

/** Only an authenticated owner can attest a release. The initial fetch sets the
 * high-water mark, including for groups which are already regressed. */
export async function activateSentry(
  ctx: AppContext,
  project: string,
  owner: Actor,
  input: z.infer<typeof sentryWatchInput>,
  recheck: () => void,
) {
  if (!allowed(ctx, project, owner, input.policy_version)) throw denied();
  if (Date.parse(input.deployed_at) > Date.now()) throw stale();
  for (const value of [input.release, input.check_name]) {
    if (value && ctx.redactor.redact(value) !== value) throw denied();
  }
  const target = destination(ctx, project);
  const { item, stamp } = await read(ctx, project, owner, input.connection_id, input.group_id);
  recheck();
  return ctx.db.transaction(
    () => {
      if (
        !allowed(ctx, project, owner, input.policy_version) ||
        destination(ctx, project) !== target ||
        !bound(ctx, project, input.connection_id) ||
        stamp !== revision(ctx, input.connection_id)
      )
        throw stale();
      const data = state(ctx, project);
      const same = data.watches.find(
        (w) => w.snapshot.scope === item.sentry.scope && w.group_id === item.id,
      );
      if (same) {
        if (
          same.connection_id === input.connection_id &&
          same.policy_version === input.policy_version &&
          same.check_name === input.check_name &&
          same.stamp === stamp &&
          same.destination === target &&
          same.release === input.release &&
          same.deployed_at === input.deployed_at
        )
          return publicWatch(ctx, project, same);
        throw stale();
      }
      if (
        data.used.includes(receipt(item.sentry.scope, item.id, input.release)) ||
        data.watches.length >= MAX_WATCHES
      )
        throw stale();
      const w: Watch = {
        ...input,
        id: randomUUID(),
        stamp,
        destination: target,
        owner,
        activated_at: Date.now(),
        snapshot: item.sentry,
        last_seen: item.version,
        next_at: Date.now() + POLL,
        state: 'watching',
        card_id: null,
        signature: null,
      };
      data.watches.push(w);
      ctx.repos.settings.setValue(watchKey(project), data);
      ctx.repos.auditLog.create({
        actor: owner,
        action: 'automation.sentry_enabled',
        target: project,
        details: { watch: w.id, connection: w.connection_id, policy: w.policy_version },
      });
      return publicWatch(ctx, project, w);
    },
    { behavior: 'immediate' },
  );
}

export function revokeSentry(ctx: AppContext, project: string, owner: Actor, id: string) {
  ctx.db.transaction(
    () => {
      const data = state(ctx, project);
      const i = data.watches.findIndex((w) => w.id === id);
      if (i < 0) throw notFound();
      data.watches.splice(i, 1);
      ctx.repos.settings.setValue(watchKey(project), data);
      ctx.repos.auditLog.create({
        actor: owner,
        action: 'automation.sentry_revoked',
        target: project,
        details: { watch: id },
      });
    },
    { behavior: 'immediate' },
  );
}

function openRegression(
  ctx: AppContext,
  projectId: string,
  w: Watch,
  item: Awaited<ReturnType<typeof readSentry>>,
) {
  const project = ctx.repos.projects.get(projectId)!;
  const policy = ctx.repos.automation.policies.get(projectId)?.policy;
  const backlog = ctx.repos.columns
    .listByProject(projectId)
    .find((c) => c.role === 'backlog' && c.trigger?.on_enter !== 'start_run');
  if (!backlog || !policy?.repo_id) throw stale();
  // Only digits from the remote incident are interpolated into the task. Event
  // titles, exception traces, client text, release strings and URLs are not commands.
  const key = 'flow.item.' + digest([projectId, 'sentry', item.sentry.scope, item.id]);
  const prior = ctx.repos.settings.findByKey(key)?.value;
  const origin = typeof prior === 'string' ? ctx.repos.cards.get(prior) : undefined;
  const linked =
    origin?.project_id === projectId &&
    origin.external_ref?.provider === 'sentry' &&
    origin.external_ref.id === item.id &&
    linkFor(ctx, origin.id)?.sentry?.scope === item.sentry.scope;
  const card = createCard(
    ctx,
    project,
    {
      column_id: backlog.id,
      kind: 'code',
      title: 'Sentry · Regression #' + item.id,
      body:
        'Prüfe die Regression der bestätigten Sentry-Gruppe #' +
        item.id +
        '. Reproduziere den Fehler lokal und ergänze einen Regressionstest. Wenn die vorliegenden Projektinformationen nicht ausreichen, frage nach.',
      acceptance: w.check_name
        ? '- [ ] [ci:' + w.check_name + ']'
        : '- [ ] Fehler reproduziert und Ursache belegt\n- [ ] Regressionstest bestanden',
      agent_config: { repo_id: policy.repo_id },
    },
    ISSUE_SYNC_ACTOR,
    {
      provider: 'sentry',
      type: 'regression',
      id: item.id,
      url: item.url,
      ...(linked ? { origin_card_id: origin.id } : {}),
    },
  );
  const payload = {
    group_id: item.id,
    count: item.sentry.count,
    last_seen: item.version,
    watch: w.id,
    policy_version: w.policy_version,
  };
  ctx.repos.cardEvents.create({
    card_id: card.id,
    actor: 'system',
    type: 'sentry_regression',
    payload,
  });
  if (linked)
    ctx.repos.cardEvents.create({
      card_id: origin.id,
      actor: 'system',
      type: 'sentry_regression_linked',
      payload: { card_id: card.id },
    });
  w.card_id = card.id;
  w.signature = signature(card);
  w.state = 'pending';
}

function acceptReading(
  ctx: AppContext,
  projectId: string,
  prior: Watch,
  item: Awaited<ReturnType<typeof readSentry>>,
  commissionSource: Commission,
) {
  ctx.events.hold(() =>
    ctx.db.transaction(
      () => {
        const data = state(ctx, projectId);
        const w = data.watches.find((row) => row.id === prior.id);
        // Compare the entire reservation after network I/O. A changed policy, deleted
        // grant or newer poll invalidates this result even if the group ID matches.
        if (!w || digest(w) !== digest(prior) || !active(ctx, projectId, w)) return;
        if (item.sentry.scope !== w.snapshot.scope || item.id !== w.group_id) throw stale();
        const seen = Date.parse(item.version);
        if (seen < Date.parse(w.last_seen)) return;
        const pause = ctx.repos.settings.findByKey('automation_paused');
        const fresh =
          seen >
          Math.max(
            Date.parse(w.last_seen),
            w.activated_at,
            Date.parse(w.deployed_at),
            pause ? Date.parse(pause.updated_at) : 0,
            Date.now() - MAX_AGE,
          );
        const changed =
          item.sentry.state === 'unresolved' &&
          (w.snapshot.state === 'resolved' || (item.sentry.regressed && !w.snapshot.regressed));
        const key = receipt(w.snapshot.scope, w.group_id, w.release);
        const verified = item.sentry.release_hash === digest(w.release);
        w.state = 'watching';
        if (fresh && verified && changed && !data.used.includes(key)) {
          openRegression(ctx, projectId, w, item);
          data.used.push(key);
        }
        // A previous release cannot consume the transition of the watched one.
        if (verified || item.sentry.state === 'resolved') w.snapshot = item.sentry;
        w.last_seen = item.version;
        ctx.repos.settings.setValue(watchKey(projectId), data);
        if (w.card_id) {
          const ok = commissionSource(ctx, w.card_id, w.owner, w.policy_version);
          w.state = ok ? 'commissioned' : 'blocked';
          ctx.repos.settings.setValue(watchKey(projectId), data);
          ctx.repos.auditLog.create({
            action: ok ? 'automation.sentry_commissioned' : 'automation.sentry_blocked',
            actor: 'system',
            target: w.card_id,
            details: { watch: w.id, policy: w.policy_version },
          });
        }
      },
      { behavior: 'immediate' },
    ),
  );
}

/** Poll a bounded number of explicitly enrolled groups. Reserve the next time before
 * I/O. Network retries reread current facts and never replay a previous command. */
export async function pollSentry(
  ctx: AppContext,
  commissionSource: Commission,
  signal?: AbortSignal,
  now = Date.now(),
) {
  const keys = ctx.db.$client
    .prepare("SELECT key FROM settings WHERE key GLOB 'automation.sentry.*'")
    .all() as { key: string }[];
  const work: { projectId: string; watch: Watch }[] = [];
  for (const { key } of keys) {
    const projectId = key.slice('automation.sentry.'.length);
    for (const watch of state(ctx, projectId).watches) {
      if (!watch.card_id && watch.next_at <= now && active(ctx, projectId, watch))
        work.push({ projectId, watch });
    }
  }
  work.sort((a, b) => a.watch.next_at - b.watch.next_at);
  for (const { projectId, watch } of work.slice(0, MAX_WATCHES)) {
    if (signal?.aborted) return;
    const data = state(ctx, projectId);
    const index = data.watches.findIndex((x) => x.id === watch.id);
    if (
      index < 0 ||
      digest(data.watches[index]) !== digest(watch) ||
      !active(ctx, projectId, watch)
    )
      continue;
    watch.next_at = now + POLL;
    data.watches[index] = watch;
    ctx.repos.settings.setValue(watchKey(projectId), data);
    try {
      const { item, stamp } = await read(
        ctx,
        projectId,
        watch.owner,
        watch.connection_id,
        watch.group_id,
      );
      if (!signal?.aborted && stamp === watch.stamp)
        acceptReading(ctx, projectId, watch, item, commissionSource);
    } catch (error) {
      const failed = state(ctx, projectId);
      const w = failed.watches.find((x) => x.id === watch.id);
      if (!w || digest(w) !== digest(watch)) continue;
      const wait =
        error instanceof AppError
          ? z.object({ retryAfter: z.number() }).safeParse(error.details).data?.retryAfter
          : undefined;
      const details = {
        watch: watch.id,
        code: error instanceof AppError ? error.code : 'unavailable',
      };
      if (w.state !== 'error')
        ctx.repos.auditLog.create({
          actor: 'system',
          target: projectId,
          action: 'automation.sentry_error',
          details,
        });
      w.state = 'error';
      w.next_at = now + Math.max(POLL, (wait ?? 0) * 1000);
      ctx.repos.settings.setValue(watchKey(projectId), failed);
    }
  }
}

export function sourceDetails(ctx: AppContext, card: Card) {
  return {
    evidence: importedEvidence(ctx, card).map(({ provider, ref }) => ({ provider, ref })),
    feedback: feedbackState(ctx, card),
    classification: classificationView(ctx, card),
  };
}
