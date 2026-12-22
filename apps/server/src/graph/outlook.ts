import { z } from 'zod';
import type { AppContext } from '../context.ts';
import { AppError, notFound } from '../errors.ts';
import { digest, denied, stale, unavailable } from '../flows/http.ts';

export type OutlookService = 'mail' | 'calendar';
export const scopes = {
  mailRead: 'Mail.Read',
  draft: 'Mail.ReadWrite',
  send: 'Mail.Send',
  calendarRead: 'Calendars.Read',
  calendarWrite: 'Calendars.ReadWrite',
};
export const remoteId = z.string().regex(/^[A-Za-z0-9_+=-]{1,2048}$/);
const itemPath = (collection: string, id: string) => `${collection}/${encodeURIComponent(id)}`;
export const mailPath = (id: string) => itemPath('/me/messages', id);
export const eventPath = (id: string) => itemPath('/me/events', id);
const configSchema = z.object({
  service: z.enum(['mail', 'calendar']),
  tenant_id: z.uuid(),
  user_id: z.uuid(),
  owner_id: z.string().min(1),
  grant_revision: z.string().min(1),
});
export const unknown = () =>
  new AppError(
    409,
    'outlook.unknown',
    'Anbieterwirkung unklar. Weitere Schreibzugriffe sind gesperrt. / Provider outcome unknown. Further writes are blocked.',
  );

class GraphRejection extends AppError {}
export const definitiveRejection = (error: unknown) => error instanceof GraphRejection;

export function outlookClient(ctx: AppContext, id: string, actor: string, service: OutlookService) {
  const binding = () => {
    const connection = ctx.connections.get(id);
    const config = configSchema.safeParse(connection.config);
    if (
      connection.type !== 'microsoft_graph' ||
      !config.success ||
      config.data.service !== service ||
      actor !== `user:${config.data.owner_id}`
    )
      throw notFound();
    return {
      stamp: digest([connection.id, connection.config, connection.scopes]),
      config: config.data,
      scopes: connection.scopes,
    };
  };
  const initial = binding();
  const account = digest([service, initial.config.tenant_id, initial.config.user_id]);
  function fresh() {
    if (binding().stamp !== initial.stamp) throw stale();
  }
  async function authorize(required: readonly string[], purpose: string) {
    fresh();
    if (!required.every((scope) => initial.scopes.includes(scope))) throw denied();
    const token = await ctx.connections.graphAccessToken(id, { actor, purpose }, required);
    fresh();
    return token;
  }
  async function request<T>(
    path: string,
    token: string,
    schema: z.ZodType<T> | null,
    options?: {
      method: 'POST' | 'PATCH' | 'DELETE';
      body?: unknown;
      etag?: string;
      expect: number;
    },
  ): Promise<T> {
    fresh();
    try {
      const response = await ctx.fetcher(`https://graph.microsoft.com/v1.0${path}`, {
        method: options?.method ?? 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          Prefer: 'IdType="ImmutableId", outlook.timezone="UTC", outlook.body-content-type="text"',
          ...(options?.body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(options?.etag === undefined ? {} : { 'If-Match': options.etag }),
        },
        redirect: 'error',
        signal: AbortSignal.timeout(12_000),
        ...(options?.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      });
      if (response.status !== (options?.expect ?? 200)) {
        await response.body?.cancel();
        if (response.status === 401)
          throw new GraphRejection(
            401,
            'outlook.auth',
            'Microsoft-Anmeldung abgelaufen. / Microsoft sign-in has expired.',
          );
        if (response.status === 403)
          throw new GraphRejection(
            403,
            'outlook.scope',
            'Microsoft-Berechtigung fehlt. / Microsoft permission is missing.',
          );
        if (response.status === 404)
          throw new GraphRejection(404, 'common.not_found', 'Nicht gefunden. / Not found.');
        if ([409, 412].includes(response.status))
          throw new GraphRejection(
            409,
            'flows.stale',
            'Vorschau erneut laden. / Refresh the preview.',
          );
        if (response.status === 429) {
          const wait = response.headers.get('retry-after');
          throw new GraphRejection(
            429,
            'outlook.rate',
            'Microsoft begrenzt Anfragen. / Microsoft is throttling requests.',
            { retryAfter: wait && /^\d{1,8}$/.test(wait) ? Number(wait) : undefined },
          );
        }
        if ([400, 405, 413, 415, 422].includes(response.status))
          throw new GraphRejection(
            422,
            'flows.rejected',
            'Microsoft hat die Aktion abgelehnt. / Microsoft rejected the action.',
          );
        throw unavailable();
      }
      if (!schema) {
        await response.body?.cancel();
        return undefined as T;
      }
      const reader = response.body?.getReader();
      if (!reader) throw unavailable();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 1_000_000) {
          await reader.cancel();
          throw unavailable();
        }
        chunks.push(value);
      }
      if (!options) fresh();
      return schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw unavailable();
    }
  }
  async function read<T>(path: string, schema: z.ZodType<T>, required: string): Promise<T> {
    const obtain = () => authorize([required], `outlook.${service}.read`);
    const token = await obtain();
    try {
      return await request(path, token, schema);
    } catch (error) {
      if (!(error instanceof GraphRejection) || error.statusCode !== 401) throw error;
      return request(path, await obtain(), schema);
    }
  }
  return { stamp: initial.stamp, account, authorize, fresh, request, read };
}
export type OutlookClient = ReturnType<typeof outlookClient>;

const mailMeta = z.object({
  id: remoteId,
  conversationId: remoteId,
  changeKey: z.string().min(1).max(2048),
  subject: z.string().max(2048).nullable(),
  receivedDateTime: z.iso.datetime({ offset: true }).nullable(),
});
const mailFields = 'id,conversationId,changeKey,subject,receivedDateTime';
export const message = (client: OutlookClient, id: string) =>
  client.read(
    `${mailPath(id)}?$select=${mailFields},bodyPreview`,
    mailMeta.extend({ bodyPreview: z.string().max(2048).nullable() }),
    scopes.mailRead,
  );
export const listMail = (client: OutlookClient) =>
  client.read(
    `/me/mailFolders/inbox/messages?$top=25&$select=${mailFields}`,
    z.object({ value: z.array(mailMeta).max(25), '@odata.nextLink': z.string().optional() }),
    scopes.mailRead,
  );

const address = z.object({ emailAddress: z.object({ address: z.email() }) });
export const draftSchema = z.object({
  id: remoteId,
  isDraft: z.literal(true),
  changeKey: z.string().min(1).max(2048),
  subject: z.string().max(2048),
  hasAttachments: z.literal(false),
  toRecipients: z.array(address).length(1),
  ccRecipients: z.array(address).max(0),
  bccRecipients: z.array(address).max(0),
});
export async function inspectDraft(client: OutlookClient, id: string) {
  const draft = await client.read(
    `${mailPath(id)}?$select=id,isDraft,changeKey,subject,hasAttachments,toRecipients,ccRecipients,bccRecipients,body`,
    draftSchema.extend({ body: z.object({ content: z.string().max(14000) }) }),
    scopes.draft,
  );
  return {
    id: draft.id,
    version: draft.changeKey,
    subject: draft.subject,
    recipient: draft.toRecipients[0]!.emailAddress.address,
    content: draft.body.content,
  };
}
export const graphMessage = ({
  subject,
  content,
  recipient,
}: {
  subject: string;
  content: string;
  recipient: string;
}) => ({
  subject,
  body: { contentType: 'Text', content },
  toRecipients: [{ emailAddress: { address: recipient } }],
});

const graphDateTime = z.object({
  dateTime: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,7})?$/),
  timeZone: z.literal('UTC'),
});
export const eventSchema = z.object({
  id: remoteId,
  '@odata.etag': z
    .string()
    .regex(/^(W\/)?"[A-Za-z0-9+/=_-]{1,2048}"$/)
    .optional(),
  subject: z.string().max(2048).nullable(),
  type: z.enum(['singleInstance', 'occurrence', 'exception', 'seriesMaster']),
  isOrganizer: z.boolean(),
  isAllDay: z.boolean(),
  isCancelled: z.boolean().optional(),
  showAs: z.enum(['free', 'tentative', 'busy', 'oof', 'workingElsewhere', 'unknown']),
  start: graphDateTime,
  end: graphDateTime,
});
const eventFields = 'id,subject,type,isOrganizer,isAllDay,isCancelled,showAs,start,end';
export const range = z
  .strictObject({ start: z.iso.datetime(), end: z.iso.datetime() })
  .refine(({ start, end }) => {
    const duration = Date.parse(end) - Date.parse(start);
    return duration > 0 && duration <= 86_400_000 * 31;
  });
export async function calendarWindow(client: OutlookClient, { start, end }: z.infer<typeof range>) {
  const query = new URLSearchParams({
    startDateTime: start,
    endDateTime: end,
    $top: '50',
    $select: eventFields,
  });
  return client.read(
    `/me/calendarView?${query}`,
    z.object({ value: z.array(eventSchema).max(50), '@odata.nextLink': z.string().optional() }),
    scopes.calendarRead,
  );
}
export async function calendarEvent(client: OutlookClient, id: string) {
  const event = await client.read(
    `${eventPath(id)}?$select=${eventFields},attendees`,
    eventSchema.extend({ attendees: z.array(address).max(250) }),
    scopes.calendarRead,
  );
  if (
    event.id !== id ||
    !event['@odata.etag'] ||
    event.type !== 'singleInstance' ||
    !event.isOrganizer ||
    event.isAllDay ||
    event.isCancelled
  )
    throw new AppError(
      422,
      'outlook.single',
      'Nur selbst organisierte Einzeltermine mit gültiger Version sind änderbar. / Updates require a single event you organize with a valid version.',
    );
  return event;
}
export const graphClock = (date: string) => ({
  dateTime: new Date(date).toISOString().slice(0, -1),
  timeZone: 'UTC',
});
