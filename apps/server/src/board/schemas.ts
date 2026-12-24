/** Request schemas of the board API that are not shared with other packages. */
import { z } from 'zod';
import {
  cardCreateSchema,
  cardKindSchema,
  cardPrioritySchema,
  cardUpdateSchema,
  columnCreateSchema,
  columnRoleSchema,
  gitProviderSchema,
  idSchema,
  projectUpdateSchema,
} from '@runlane/shared';

/** Position between neighbours; both `null` means the end of the list. */
export const positionSchema = z.object({
  after_id: idSchema.nullable().default(null),
  before_id: idSchema.nullable().default(null),
});
export type Position = z.output<typeof positionSchema>;

export const projectPatchSchema = projectUpdateSchema;

export const columnAddSchema = columnCreateSchema.extend(positionSchema.shape);
export const cardAddSchema = cardCreateSchema.extend(positionSchema.shape);

/**
 * What the caller read before changing a card: the version and, per changed field, the value the
 * change is based on. Optional, so that older clients keep working without the check.
 */
const expectedSchema = z.strictObject({
  updated_at: z.string().max(40).optional(),
  // Stored values are only compared, never written, so they are not validated again.
  ...(Object.fromEntries(
    Object.keys(cardUpdateSchema.shape).map((key) => [key, z.unknown().optional()]),
  ) as Record<keyof typeof cardUpdateSchema.shape, z.ZodOptional<z.ZodUnknown>>),
});
export type ExpectedCard = z.output<typeof expectedSchema>;
export const cardPatchSchema = cardUpdateSchema.extend({ expected: expectedSchema.optional() });

export const columnDeleteQuerySchema = z.object({ move_to: idSchema.optional() });

const archivedQuery = z.enum(['true', 'false', 'all']).default('false');
export const toArchived = (value: z.output<typeof archivedQuery>): boolean | undefined =>
  value === 'all' ? undefined : value === 'true';

export const projectListQuerySchema = z.object({ archived: archivedQuery });

export const cardListQuerySchema = z.object({
  column_id: idSchema.optional(),
  /** "Status" filter: the role of the column the card is in. */
  role: columnRoleSchema.optional(),
  kind: cardKindSchema.optional(),
  priority: cardPrioritySchema.optional(),
  /** May be repeated; a card needs all of them. */
  label: z.preprocess((value) => (value === undefined ? [] : [value].flat()), z.array(z.string())),
  assignee: z
    .string()
    .regex(/^(user|agent)(:.+)?$/)
    .optional(),
  /** Case-insensitive search in reference, title and text. */
  q: z.string().trim().max(200).optional(),
  archived: archivedQuery,
});
export type CardListQuery = z.output<typeof cardListQuerySchema>;

// Owner, name and branch end up in file paths and git arguments on the runner, hence the limits.
const segment = /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/;
const repoShape = {
  provider: gitProviderSchema,
  /** GitLab groups may be nested (`group/sub`); empty for local repositories. */
  owner: z
    .string()
    .max(200)
    .refine((value) => value === '' || value.split('/').every((part) => segment.test(part))),
  name: z.string().max(100).regex(segment),
  default_branch: z
    .string()
    .max(200)
    .regex(/^(?!-)(?!.*\.\.)[^\s~^:?*[\\]+$/),
  connection_id: idSchema.nullable(),
  local_path: z.string().min(1).nullable(),
  runner_paths: z.record(z.string(), z.string().min(1)),
  primary: z.boolean(),
};

export const repoCreateSchema = z.object({
  ...repoShape,
  owner: repoShape.owner.default(''),
  default_branch: repoShape.default_branch.default('main'),
  connection_id: repoShape.connection_id.default(null),
  local_path: repoShape.local_path.default(null),
  runner_paths: repoShape.runner_paths.default({}),
  primary: repoShape.primary.default(false),
});
export const repoUpdateSchema = z.object(repoShape).partial();
/** `check=true`: answer with the warning about the local folder instead of saving. */
export const repoCheckSchema = z.object({ check: z.enum(['true', 'false']).optional() });
