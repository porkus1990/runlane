import { z } from 'zod';
import {
  sentryId,
  sentryProject,
  sentryProjectPath,
  storedSentryTarget,
} from '../connections/sentry.ts';
import { AppError, notFound } from '../errors.ts';
import { digest, invalid, unavailable, type Client } from './http.ts';

const state = z.enum(['unresolved', 'resolved', 'ignored', 'archived']);
export const sentrySnapshot = z.object({
  scope: z.string(),
  count: z.number().int().nonnegative(),
  state,
  regressed: z.boolean(),
  release_hash: z.string().optional(),
  change: z.enum(['regression', 'increase']).optional(),
});

const group = z.object({
  id: sentryId,
  shortId: z.string().regex(/^[A-Z0-9_-]{1,120}$/i),
  project: sentryProject,
  lastSeen: z.iso.datetime({ offset: true }),
  count: z
    .union([
      z.number(),
      z
        .string()
        .regex(/^\d{1,16}$/)
        .transform(Number),
    ])
    .pipe(sentrySnapshot.shape.count),
  status: state,
  substatus: z.string().nullish(),
  lastRelease: z.object({ version: z.string().regex(/^[^\s/\\]{1,200}$/) }).nullish(),
});

export async function readSentry(c: Client, key: string, project: string | undefined) {
  if (!sentryId.safeParse(key).success) throw invalid();
  const target = storedSentryTarget(c.conn.config);
  if (!target)
    throw new AppError(
      422,
      'flows.sentry_target',
      'Sentry-Organisation und Projektbindungen fehlen.',
    );
  if (target.project !== project) throw notFound();

  const data = sentryProject.safeParse(await c.call(sentryProjectPath(target))).data;
  if (!data || data.slug !== target.sentryProject) throw notFound();
  const raw = await c.call('/organizations/' + target.organization + '/issues/' + key + '/');
  // Verify target before handling any group fields, including errors about their format.
  const identity = group.pick({ id: true, project: true }).safeParse(raw).data;
  if (
    !identity ||
    identity.id !== key ||
    identity.project.id !== data.id ||
    identity.project.slug !== target.sentryProject
  )
    throw notFound();
  const issue = group.safeParse(raw).data;
  if (!issue) throw unavailable();
  return {
    id: issue.id,
    key: issue.shortId,
    title: 'Sentry ' + issue.shortId + ' · #' + issue.id,
    version: new Date(issue.lastSeen).toISOString(),
    body: [issue.status, '× ' + issue.count, 'Release ' + (issue.lastRelease?.version ?? '—')].join(
      '\n',
    ),
    url: 'https://' + target.organization + '.sentry.io/issues/' + issue.id + '/',
    sentry: {
      scope: digest([target.organization, data.id]),
      count: issue.count,
      state: issue.status,
      regressed: issue.substatus === 'regressed',
      ...(issue.lastRelease && { release_hash: digest(issue.lastRelease.version) }),
    },
  };
}

export function sentryChange(
  current: z.infer<typeof sentrySnapshot>,
  previous?: z.infer<typeof sentrySnapshot>,
) {
  if (!previous) return undefined;
  if (
    (current.regressed && !previous.regressed) ||
    (previous.state === 'resolved' && current.state === 'unresolved')
  )
    return 'regression';
  if (current.count > previous.count) return 'increase';
  return previous.change;
}
