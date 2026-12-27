/**
 * Configuration of the `git-files` connector (SY-7). Everything here is data: where the board files are and
 * where inside a document the board name, columns, cards and card fields stand. Paths are plain dot paths
 * (`meta.priority`, a trailing `[]` marks a list); nothing is evaluated.
 */
import { z } from 'zod';
import { GIT_FILES_PRESETS } from './presets.ts';

const SEGMENT = '[A-Za-z0-9_-]+';
const PATH_RE = new RegExp(`^${SEGMENT}(\\.${SEGMENT})*$`);
const LIST_RE = new RegExp(`^${SEGMENT}(\\.${SEGMENT})*\\[\\]$`);
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

const noForbidden = (value: string) =>
  !value
    .replace(/\[\]$/, '')
    .split('.')
    .some((segment) => FORBIDDEN_SEGMENTS.has(segment));

/** A dot path such as `meta.priority`. */
const valuePath = z.string().min(1).max(200).regex(PATH_RE).refine(noForbidden);
/** A dot path to a list such as `cards[]`. */
const listPath = z.string().min(1).max(200).regex(LIST_RE).refine(noForbidden);

/** Key of an external field as it appears in the mapping of a link (`title`, `status`, `wer`). */
const fieldKey = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9_-]*$/);

const refName = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_.-]+$/);

const branchName = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9._/-]+$/)
  .refine(
    (v) =>
      !v.includes('..') &&
      !v.startsWith('-') &&
      !v.startsWith('/') &&
      !v.endsWith('/') &&
      !v.endsWith('.lock'),
    { message: 'invalid branch name' },
  );

const pathPattern = z
  .string()
  .min(1)
  .max(300)
  .regex(/^[A-Za-z0-9._\-/*?]+$/)
  .refine((v) => !v.startsWith('/') && !v.split('/').includes('..'), {
    message: 'pattern must stay inside the repository',
  });

const mailbox = z
  .string()
  .min(3)
  .max(200)
  .regex(/^[^\s<>@]+@[^\s<>@]+$/);

/** Longest regular expression a rule may carry, and the longest text it is applied to (limits backtracking). */
const PATTERN_MAX = 200;
const MATCH_INPUT_MAX = 500;
export { MATCH_INPUT_MAX };

const pattern = z
  .string()
  .min(1)
  .max(PATTERN_MAX)
  .refine(
    (v) => {
      try {
        new RegExp(v, 'iu');
        return true;
      } catch {
        return false;
      }
    },
    { message: 'invalid pattern' },
  );

/** One test on a card. `$group` is the title of the column the card stands in. All set tests must hold. */
export const conditionSchema = z.strictObject({
  path: z.union([z.literal('$group'), valuePath]),
  equals: z.string().max(200).optional(),
  matches: pattern.optional(),
  notMatches: pattern.optional(),
  /** `true`: the value is a non-empty text (or another non-null value). */
  present: z.boolean().optional(),
});
export type Condition = z.infer<typeof conditionSchema>;

const rulesSchema = z.strictObject({
  kind: z.literal('rules'),
  /** First rule whose conditions all hold gives the value; otherwise `default`. */
  rules: z
    .array(
      z.strictObject({
        when: z.array(conditionSchema).min(1).max(10),
        value: z.string().min(1).max(100),
      }),
    )
    .max(30),
  default: z.string().min(1).max(100),
  /**
   * Write-back: the requested value is turned into the card path `path` by looking for a column whose rules that
   * only look at `$group` give that value (`column` id). A card that stands in such a column stays there. Without
   * a matching column the value is not sent (see `create`). Without `write` the field is read-only.
   */
  write: z
    .strictObject({
      path: valuePath,
      /** Column titles that are never chosen for a value they only get by `default` (finished, in progress). */
      notByDefault: pattern.optional(),
      /** Value -> title of a column that is added at the end if no column gives the value. */
      create: z
        .record(z.string().min(1).max(100), z.string().min(1).max(100))
        .refine((r) => Object.keys(r).length <= 20, { message: 'too many columns to create' })
        .optional(),
    })
    .optional(),
});

const listSchema = z.strictObject({
  kind: z.literal('list'),
  constants: z.array(z.string().min(1).max(100)).max(20).default([]),
  paths: z.array(valuePath).max(20).default([]),
});

const textSchema = z.strictObject({
  kind: z.literal('text'),
  /** Sections `## <title>` with the value at `path` (left out when empty). */
  sections: z
    .array(z.strictObject({ title: z.string().min(1).max(100), path: valuePath }))
    .max(20)
    .default([]),
  /** A last section with one line per top-level card key that is not in `exclude`. */
  rest: z
    .strictObject({
      title: z.string().min(1).max(100),
      exclude: z.array(z.string().min(1).max(64)).max(50).default([]),
      /** Label of a first line with the title of the column (`- <label>: <title>`). */
      groupLabel: z.string().min(1).max(100).optional(),
    })
    .optional(),
});

/** A field computed from a card (never written, except `rules` with `write`). Data only, nothing is evaluated. */
export const derivedSchema = z.discriminatedUnion('kind', [rulesSchema, listSchema, textSchema]);
export type DerivedField = z.infer<typeof derivedSchema>;

/** Ready-made configurations (see `presets.ts`); explicit values of the source win over the preset. */
export const PRESET_NAMES = ['personal-cockpit'] as const;

export const DEFAULT_AUTHOR = { name: 'Runlane', email: 'noreply@runlane.invalid' } as const;

export const gitFilesConfigSchema = z
  .strictObject({
    repository: z.strictObject({
      provider: z.enum(['github', 'gitea', 'gitlab']),
      owner: refName,
      name: refName,
      /** Address of a self-hosted Gitea or GitLab; GitHub's address is fixed. */
      baseUrl: z.string().min(1).max(300).optional(),
    }),
    branch: branchName.default('main'),
    /** Glob: `*` any characters except `/`, `**` anything, `?` one character. Every matching file is one board. */
    pathPattern: pathPattern.default('board/projects/*.json'),
    /** Optional file that lists the boards in order (`list` of objects, `key` = file name without extension). */
    boardOrder: z
      .strictObject({
        path: z
          .string()
          .min(1)
          .max(300)
          .regex(/^[A-Za-z0-9._\-/]+$/)
          .refine((v) => !v.startsWith('/') && !v.split('/').includes('..'), {
            message: 'path must stay inside the repository',
          }),
        list: listPath.default('projects[]'),
        key: valuePath.default('slug'),
      })
      .optional(),
    /** YAML is a documented gap (it needs a parser dependency). */
    format: z.enum(['json']).default('json'),
    mapping: z
      .strictObject({
        /** Where the board name stands (in the document). Falls back to the file name. */
        boardName: valuePath.default('title'),
        /** List of columns and, inside one column, its id and title. */
        columns: listPath.default('columns[]'),
        columnId: valuePath.default('id'),
        columnTitle: valuePath.default('title'),
        /** List of cards and, inside one card, its id. */
        cards: listPath.default('cards[]'),
        cardId: valuePath.default('id'),
        /** Path (inside one card) of the id of the column the card stands in. */
        cardColumn: valuePath.default('column'),
        /** External field key -> path inside one card. `status` is the field the link maps to columns. */
        fields: z
          .record(fieldKey, valuePath)
          .refine((r) => Object.keys(r).length <= 50, { message: 'too many fields' })
          .default({ title: 'title', status: 'column', text: 'text' }),
        /** Computed fields (key -> rule); the key must not be in `fields`. */
        derived: z
          .record(fieldKey, derivedSchema)
          .refine((r) => Object.keys(r).length <= 20, { message: 'too many derived fields' })
          .default({}),
      })
      .prefault({}),
    /** Name of a ready-made configuration; its values are the defaults of this source. */
    preset: z.enum(PRESET_NAMES).optional(),
    /** Every written commit also adds an entry to this log file (`{ entries: [...] }`, newest first). */
    changeLog: z
      .strictObject({
        path: z
          .string()
          .min(1)
          .max(300)
          .regex(/^[A-Za-z0-9._\-/]+$/)
          .refine((v) => !v.startsWith('/') && !v.split('/').includes('..'), {
            message: 'path must stay inside the repository',
          }),
        limit: z.number().int().min(1).max(1000).default(300),
        by: z.string().min(1).max(50).default('runlane'),
        kind: z.string().min(1).max(50).default('Sync'),
      })
      .optional(),
    /** If set, only these field keys may be written at all (the connector refuses every other one). */
    allowWrite: z.array(fieldKey).max(50).optional(),
    /** Field keys that are never written, whatever a link allows (for Cockpit: `wer`). */
    protected: z.array(fieldKey).max(50).default([]),
    writeMode: z.enum(['pull_request', 'direct']).default('pull_request'),
    author: z
      .strictObject({
        name: z
          .string()
          .min(1)
          .max(100)
          .regex(/^[^<>\n\r]+$/),
        email: mailbox,
      })
      .default({ ...DEFAULT_AUTHOR }),
  })
  .refine((c) => !Object.keys(c.mapping.derived).some((key) => key in c.mapping.fields), {
    message: 'a derived field must not reuse the key of a plain field',
    path: ['mapping', 'derived'],
  });

export type GitFilesConfig = z.infer<typeof gitFilesConfigSchema>;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Fills the defaults of a preset into a raw configuration: explicit values win, `protected` is the union, and
 * keys of `mapping.fields`/`mapping.derived` of the source replace the whole preset table of that name.
 */
export function applyPreset(raw: unknown): unknown {
  if (!isRecord(raw) || typeof raw['preset'] !== 'string') return raw;
  const preset = GIT_FILES_PRESETS[raw['preset'] as (typeof PRESET_NAMES)[number]];
  if (!preset) return raw;
  const mapping = isRecord(raw['mapping']) ? raw['mapping'] : {};
  const own = Array.isArray(raw['protected']) ? raw['protected'] : [];
  return {
    ...preset,
    ...raw,
    mapping: withWriteDefaults({ ...preset.mapping, ...mapping }, preset.mapping.derived),
    protected: [...new Set([...preset.protected, ...own])],
    changeLog: raw['changeLog'] ?? preset.changeLog,
  };
}

/** Label of the group line older versions of the preset put into the text. */
const OLD_GROUP_LABEL = 'Gruppe im Cockpit';

/**
 * A stored source holds the whole derived table, so what the preset gained later is filled in: write options of
 * rules that write to the same path, and the keys the "rest" list of a text leaves out.
 */
function withWriteDefaults(
  mapping: Record<string, unknown>,
  preset: Record<string, unknown>,
): Record<string, unknown> {
  const derived = mapping['derived'];
  if (!isRecord(derived)) return mapping;
  const out: Record<string, unknown> = { ...derived };
  for (const [key, rule] of Object.entries(derived)) {
    const base = preset[key];
    if (isRecord(rule) && isRecord(rule['rest']) && isRecord(base) && isRecord(base['rest'])) {
      const rest = { ...rule['rest'] };
      if (Array.isArray(rest['exclude']) && Array.isArray(base['rest']['exclude']))
        rest['exclude'] = [...new Set([...rest['exclude'], ...base['rest']['exclude']])];
      if (rest['groupLabel'] === OLD_GROUP_LABEL) delete rest['groupLabel'];
      out[key] = { ...rule, rest };
      continue;
    }
    const write = isRecord(rule) ? rule['write'] : undefined;
    const known = isRecord(base) ? base['write'] : undefined;
    if (!isRecord(rule) || !isRecord(write) || !isRecord(known)) continue;
    if (write['path'] === known['path']) out[key] = { ...rule, write: { ...known, ...write } };
  }
  return { ...mapping, derived: out };
}

/** The schema sources are validated with: preset first, then the strict schema. */
export const gitFilesInputSchema = z.preprocess(
  applyPreset,
  gitFilesConfigSchema,
) as unknown as z.ZodType<GitFilesConfig>;

/** Configuration used to describe the connector before a source exists. */
export const DESCRIBE_CONFIG = {
  repository: { provider: 'github', owner: 'example', name: 'boards' },
} as const;

/** Glob to regular expression (anchored). */
export function globToRegExp(pattern: string): RegExp {
  let out = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === '*' && pattern[i + 1] === '*') {
      out += '.*';
      i += 1;
      if (pattern[i + 1] === '/') i += 1;
    } else if (ch === '*') out += '[^/]*';
    else if (ch === '?') out += '[^/]';
    else out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

/** Leading directories of the pattern without wildcards (limits the listing of the tree). */
export function staticPrefix(pattern: string): string {
  const parts = pattern.split('/');
  const fixed: string[] = [];
  for (const part of parts.slice(0, -1)) {
    if (/[*?]/.test(part)) break;
    fixed.push(part);
  }
  return fixed.length ? `${fixed.join('/')}/` : '';
}
