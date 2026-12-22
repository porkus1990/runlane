import { z } from 'zod';
import { baseShape, idSchema, jsonRecordSchema, timestampSchema } from '../common.ts';

/** Built-in connection types; plugins may define further ones, hence `type` is a free string. */
export const BUILTIN_CONNECTION_TYPES = [
  'github',
  'gitea',
  'gitlab',
  'anthropic',
  'google',
  'openai',
  'gemini',
  'microsoft_graph',
] as const;

export const GRAPH_CONNECTION_TYPE = 'microsoft_graph';
export const GRAPH_SERVICES = ['mail', 'calendar', 'drive', 'sharepoint'] as const;
export type GraphService = (typeof GRAPH_SERVICES)[number];
export const GRAPH_CAPABILITIES = ['read', 'draft', 'write'] as const;
export type GraphCapability = (typeof GRAPH_CAPABILITIES)[number];
export const GRAPH_SCOPES: Readonly<
  Record<GraphService, Partial<Record<GraphCapability, string>>>
> = {
  mail: { read: 'Mail.Read', draft: 'Mail.ReadWrite', write: 'Mail.Send' },
  calendar: { read: 'Calendars.Read', write: 'Calendars.ReadWrite' },
  drive: { read: 'Files.Read' },
  sharepoint: { read: 'Sites.Selected' },
};

const graphGuid = z.uuid().transform((value) => value.toLowerCase());
const graphTarget = {
  tenant_id: graphGuid,
  client_id: graphGuid,
  user_id: graphGuid,
};
export const graphTargetSchema = z.discriminatedUnion('service', [
  z.strictObject({ ...graphTarget, service: z.enum(['mail', 'calendar', 'drive']) }),
  z.strictObject({
    ...graphTarget,
    service: z.literal('sharepoint'),
    site_id: z
      .string()
      .trim()
      .toLowerCase()
      .refine((value) => {
        const [host, site, web, extra] = value.split(',');
        return (
          extra === undefined &&
          /^[a-z0-9-]+\.sharepoint\.com$/.test(host ?? '') &&
          z.uuid().safeParse(site).success &&
          z.uuid().safeParse(web).success
        );
      }),
    drive_id: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_!-]{1,150}$/),
  }),
]);
export type GraphTarget = z.output<typeof graphTargetSchema>;

export const CONNECTION_STATUSES = ['unchecked', 'ok', 'error'] as const;

export const connectionSchema = z.object({
  ...baseShape,
  type: z.string().min(1),
  name: z.string().min(1),
  /** Non-secret configuration. */
  config: jsonRecordSchema,
  secret_ref: idSchema.nullable(),
  status: z.enum(CONNECTION_STATUSES),
  scopes: z.array(z.string()),
  last_checked_at: timestampSchema.nullable(),
});
export type Connection = z.infer<typeof connectionSchema>;

/** Connection as returned by the API: the secret only ever appears masked (`ghp_…a1F3`). */
export const publicConnectionSchema = connectionSchema
  .omit({ secret_ref: true })
  .extend({ secret_hint: z.string().nullable() });
export type PublicConnection = z.infer<typeof publicConnectionSchema>;

export const connectionCreateSchema = z.object({
  type: z.string().min(1),
  name: z.string().min(1).max(100),
  config: jsonRecordSchema.default({}),
  secret: z.string().min(1).optional(),
});
export type ConnectionCreate = z.input<typeof connectionCreateSchema>;
