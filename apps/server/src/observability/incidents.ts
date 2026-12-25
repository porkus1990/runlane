import { createRepositories } from '@runlane/db';
import { idSchema } from '@runlane/shared';
import { z } from 'zod';
import { storeCard } from '../board/cards.ts';
import { apiCard } from '../board/common.ts';
import type { AppContext } from '../context.ts';
import { notFound } from '../errors.ts';
import type { Target } from './provider.ts';

const alerts = {
  RunlaneQueueBlocked: ['Warteschlange blockiert', 'Queue blocked'],
  RunlaneRunnerHeartbeatMissing: ['Runner-Heartbeat fehlt', 'Runner heartbeat missing'],
} as const;

// Grafana sends extra labels, annotations and links in the standard webhook payload.
// Parse only the fields needed for identity and status, and never store external text or links.
export const message = z.object({
  receiver: z.string().max(63),
  truncatedAlerts: z.literal(0).optional(),
  alerts: z
    .array(
      z.object({
        status: z.enum(['firing', 'resolved']),
        fingerprint: z.string().regex(/^[a-f0-9]{16}$/),
        startsAt: z.iso.datetime({ offset: true }),
        endsAt: z.iso.datetime({ offset: true }),
        labels: z.object({
          alertname: z.enum(['RunlaneQueueBlocked', 'RunlaneRunnerHeartbeatMissing']),
          runlane_project: idSchema,
          service: z.string().max(63),
        }),
      }),
    )
    .min(1)
    .max(25),
});

export function receiveAlerts(ctx: AppContext, target: Target, input: z.infer<typeof message>) {
  const provider = target.grafana;
  const project = ctx.repos.projects.get(target.project);
  const column = provider && ctx.repos.columns.get(provider.column);
  if (
    !project ||
    project.archived ||
    !provider ||
    !column ||
    column.project_id !== project.id ||
    input.receiver !== provider.contact ||
    input.alerts.some(
      ({ labels }) =>
        labels.runlane_project !== target.project || labels.service !== target.service,
    )
  )
    throw notFound();
  const changes = ctx.db.transaction((tx) => {
    const repos = createRepositories(tx);
    const find = ctx.db.$client.prepare(`SELECT id FROM cards WHERE project_id=?
      AND json_extract(external_ref,'$.provider')='grafana'
      AND json_extract(external_ref,'$.type')='incident'
      AND json_extract(external_ref,'$.id')=?`);
    const changed = [];
    for (const alert of input.alerts) {
      const started = new Date(alert.startsAt).toISOString();
      const ended = alert.status === 'resolved' ? new Date(alert.endsAt).toISOString() : null;
      if (ended && ended < started) throw notFound();
      const key = `${provider.contact}/${alert.labels.alertname}/${alert.fingerprint}/${started}`;
      const row = find.get(project.id, key) as { id: string } | undefined;
      let card = row ? repos.cards.get(row.id) : undefined;
      const created = !card;
      if (!card) {
        const [de, en] = alerts[alert.labels.alertname];
        card = storeCard(
          repos,
          project,
          {
            column_id: column.id,
            title: `${de} / ${en}`,
            body: `${target.service} · ${started}\n\n[Diagnose / Diagnostics](/system)`,
            kind: 'research',
          },
          'system',
          { provider: 'grafana', type: 'incident', id: key },
        );
      }
      if (!ended || card.external_ref?.resolved_at) {
        if (created) changed.push({ card, created });
        continue;
      }
      const resolved = repos.cards.update(card.id, {
        external_ref: { ...card.external_ref!, resolved_at: ended },
      })!;
      repos.cardEvents.create({
        card_id: card.id,
        type: 'updated',
        actor: 'system',
        payload: { fields: ['external_ref'] },
      });
      const comment = repos.cardComments.create({
        card_id: card.id,
        author: 'system',
        body: `Entwarnung / Resolved · ${ended}`,
        code: 'incident.resolved',
        params: { time: ended },
      });
      changed.push({ card: resolved, created, comment });
    }
    return changed;
  });
  for (const { card, created, comment } of changes) {
    ctx.events.publish({
      type: created ? 'card.created' : 'card.updated',
      project_id: project.id,
      data: { card: apiCard(project, card), actor: 'system' },
    });
    if (comment)
      ctx.events.publish({
        type: 'card.commented',
        project_id: project.id,
        data: { card_id: card.id, comment, actor: 'system' },
      });
  }
  return { changed: changes.length };
}
