import { captureEvidence } from '../automation/source-evidence.ts';
import { isFinalStatus, type Actor, type Run } from '@runlane/shared';
import { z } from 'zod';
import { createCard, updateCard } from '../board/cards.ts';
import { cardRef, findProject } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { denied, digest, invalid, revision, stale } from './http.ts';
import { source } from './sources.ts';
import { sentryChange, sentrySnapshot } from './sentry.ts';

const linkSchema = z.object({
  card: z.string(),
  connection: z.string(),
  item: z.string(),
  tab: z.string().optional(),
  version: z.string(),
  stamp: z.string(),
  local: z.string(),
  remote: z.string(),
  knowledge: z.boolean(),
  sentry: sentrySnapshot.optional(),
  graphFile: z
    .object({
      drive: z.string(),
      item: z.string(),
      site: z.string().optional(),
      location: z.string(),
      word: z.boolean(),
    })
    .optional(),
});
const localHash = ({ title, body }: { title: string; body: string }) => digest([title, body]);
export const linkFor = (ctx: AppContext, id: string) =>
  linkSchema.safeParse(ctx.repos.settings.findByKey('flow.card.' + id)?.value).data;

export async function inspect(
  ctx: AppContext,
  actor: Actor,
  input: { connection: string; project: string; key: string; tab?: string | undefined },
) {
  const project = findProject(ctx, input.project);
  if (project.archived) throw stale();
  const connection = ctx.connections.get(input.connection);
  if (connection.type === 'azure_devops' && connection.config['scope'] !== project.id)
    throw denied();
  const item = await source(ctx, input.connection, actor, input.key, input.tab, project.id);
  const scope = item.provider === 'google' ? 'googledrive' : item.provider;
  const identity = digest([project.id, scope, item.tenant, item.id]);
  const key = 'flow.item.' + identity;
  const scoped = ctx.repos.settings.findByKey(key)?.value;
  const legacyKey = item.sentry && 'flow.item.' + digest([project.id, scope, '', item.id]);
  const legacy = legacyKey && ctx.repos.settings.findByKey(legacyKey)?.value;
  const legacyLink = typeof legacy === 'string' ? linkFor(ctx, legacy) : undefined;
  const bound =
    scoped ??
    (legacyLink?.connection === input.connection && !legacyLink.sentry ? legacy : undefined);
  const externalRef = {
    provider: item.provider,
    type: item.privateText ? 'source' : 'issue',
    id: item.id,
    url: item.url,
  };
  const current = typeof bound === 'string' ? ctx.repos.cards.get(bound) : undefined;
  const prev = current && linkFor(ctx, current.id);
  if (
    (bound &&
      (!prev ||
        !current ||
        current.project_id !== project.id ||
        current.archived ||
        current.external_ref?.id !== item.id ||
        current.external_ref.type !== externalRef.type ||
        (current.external_ref.provider !== item.provider &&
          ![item.provider, current.external_ref.provider].every((t) =>
            ['google', 'googledrive'].includes(t),
          )))) ||
    (item.sentry && prev?.sentry && item.version < prev.version)
  )
    throw stale();
  const column = ctx.repos.columns
    .listByProject(project.id)
    .find((c) => c.role === 'backlog' && c.trigger?.on_enter !== 'start_run');
  if (!current && !column) throw invalid();
  const change = item.sentry && sentryChange(item.sentry, prev?.sentry);
  const body = change === 'increase' ? item.body.replace('\n× ', '\n↑ × ') : item.body;
  const fields = {
    title: item.title,
    body: [
      item.provider + ' · ' + item.key + ' · ' + item.version,
      item.url,
      item.privateText ? 'Runlane MCP · read_source' : body,
      ...(change === 'regression' ? ['Regression'] : []),
    ].join('\n\n'),
  };
  const conflict = Boolean(
    current &&
    prev &&
    (prev.local !== localHash(current) ||
      prev.connection !== input.connection ||
      prev.stamp !== item.stamp),
  );
  const remote = digest(item);
  const token = digest([
    actor,
    input,
    remote,
    identity,
    prev,
    current?.updated_at,
    current && localHash(current),
    column?.id,
  ]);
  const preview = {
    ...fields,
    url: item.url,
    version: item.version,
    tabs: item.tabs,
    selectedTab: item.selectedTab,
    excerpt: item.privateText ? item.body.slice(0, 3200) : undefined,
    knowledge: !!item.privateText,
    sentryChange: change,
    ...(item.graphFile && {
      word: item.graphFile.word,
      fileChange:
        prev?.graphFile &&
        (prev.version !== item.version ||
          prev.graphFile.location !== item.graphFile.location ||
          prev.remote !== remote),
    }),
    conflict,
    token,
    ref: current && cardRef(project, current),
    local: conflict && current ? { title: current.title, body: current.body } : undefined,
  };
  return {
    preview,
    apply(confirmed: string, replace = false) {
      if (
        token !== confirmed ||
        (conflict && !replace) ||
        item.stamp !== revision(ctx, input.connection)
      )
        throw stale();
      if (current && ctx.repos.runs.listByCard(current.id).some((r) => !isFinalStatus(r.status)))
        throw stale();
      return ctx.db.transaction(
        () => {
          // Recheck under the write lock. Two imports can finish their provider reads together.
          const now = ctx.repos.settings.findByKey(key)?.value;
          if (
            now !== scoped ||
            (legacyKey && ctx.repos.settings.findByKey(legacyKey)?.value !== legacy) ||
            digest(ctx.repos.projects.get(project.id)) !== digest(project) ||
            (current &&
              (digest(ctx.repos.cards.get(current.id)) !== digest(current) ||
                digest(linkFor(ctx, current.id)) !== digest(prev))) ||
            (!current && column && digest(ctx.repos.columns.get(column.id)) !== digest(column))
          )
            throw stale();
          const card = current
            ? updateCard(ctx, current.id, fields, actor, externalRef)
            : createCard(
                ctx,
                project,
                { ...fields, kind: item.privateText ? 'research' : 'code', column_id: column!.id },
                actor,
                externalRef,
              );
          captureEvidence(ctx, card);
          ctx.repos.settings.setValue(key, card.id);
          ctx.repos.settings.setValue('flow.card.' + card.id, {
            card: card.id,
            connection: input.connection,
            item: item.id,
            ...(item.selectedTab && { tab: item.selectedTab }),
            version: item.version,
            stamp: item.stamp,
            local: localHash(card),
            remote,
            knowledge: !!item.privateText,
            ...(item.graphFile && { graphFile: item.graphFile }),
            ...(item.sentry && { sentry: { ...item.sentry, change } }),
          });
          ctx.repos.auditLog.create({
            action: current ? 'flow.refreshed' : 'flow.linked',
            actor,
            target: card.id,
            details: { provider: item.provider, remote, replace },
          });
          return { ref: card.ref, slug: project.slug };
        },
        { behavior: 'immediate' },
      );
    },
  };
}

/** No document text in the board, settings or tool arguments. A live run can only fetch its own approved version. */
export async function readLinked(ctx: AppContext, run: Run, actor: Actor) {
  const link = linkFor(ctx, run.card_id);
  if (!link?.knowledge) throw denied();
  function active() {
    const now = ctx.repos.runs.get(run.id);
    const card = ctx.repos.cards.get(run.card_id);
    if (
      !now ||
      now.card_id !== run.card_id ||
      now.status !== 'running' ||
      !card ||
      card.archived ||
      ctx.repos.projects.get(card.project_id)?.archived !== false ||
      digest(linkFor(ctx, run.card_id)) !== digest(link) ||
      revision(ctx, link!.connection) !== link!.stamp
    )
      throw denied();
  }
  active();
  let reader = actor;
  if (link.graphFile) {
    // Only the active, card-bound MCP call can use the owner's explicit file grant.
    // The item, account and revision are taken from the confirmed link, never tool input.
    if (actor !== 'agent:' + run.id) throw denied();
    const account = ctx.connections.get(link.connection);
    const owner = String(account.config['owner_id']);
    if (
      account.type !== 'microsoft_graph' ||
      ctx.repos.users.get(owner)?.role !== 'owner' ||
      ctx.repos.access.identity(owner)?.disabled
    )
      throw denied();
    reader = 'user:' + owner;
    ctx.repos.auditLog.create({
      action: 'flow.file_requested',
      actor,
      target: run.card_id,
      details: { connection: link.connection },
    });
  }
  const item = await source(ctx, link.connection, reader, link.item, link.tab);
  active();
  if (!item.privateText || digest(item) !== link.remote) throw stale();
  return { title: item.title, version: item.version, text: item.body };
}
