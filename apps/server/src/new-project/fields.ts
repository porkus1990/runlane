/** The form fields of a "new project" card (PLAN 10.2) with the workspace defaults. */
import { z } from 'zod';
import { PROJECT_NAME_PATTERN } from '@werkbank/runner-core';
import type { Card, Connection } from '@werkbank/shared';
import type { AppContext } from '../context.ts';

const HOSTED = ['github', 'gitea', 'gitlab'];
// GitLab groups may be nested.
const owner = z.string().regex(/^$|^[A-Za-z0-9_][A-Za-z0-9._-]*(\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/);
const templateRepo = z.string().regex(/^$|^[A-Za-z0-9_][A-Za-z0-9._-]*(\/[A-Za-z0-9._-]+)+$/);

export const defaultsSchema = z.object({
  connection_id: z.string().nullable().default(null),
  owner: owner.max(200).default(''),
  private: z.boolean().default(true),
});
export type NewProjectDefaults = z.infer<typeof defaultsSchema>;
export const DEFAULTS_KEY = 'new_project_defaults';

export function newProjectDefaults(ctx: AppContext): NewProjectDefaults {
  const stored = ctx.repos.settings.list().find((s) => s.key === DEFAULTS_KEY)?.value;
  return defaultsSchema.safeParse(stored ?? {}).data ?? defaultsSchema.parse({});
}

const text = z.string().trim().default('');
const fieldsSchema = z.object({
  name: text,
  connection_id: text,
  owner: text,
  private: z.boolean().optional(),
  template: z.enum(['empty', 'repo', 'agent']).catch('agent'),
  template_repo: text,
  path: text,
});

export interface NewProjectSpec {
  name: string;
  connection: Connection;
  owner: string;
  private: boolean;
  template: 'empty' | 'repo' | 'agent';
  template_repo: string;
  path: string | null;
}

/** The spec of the card, or the German names of what is missing or wrong. */
export function newProjectSpec(
  ctx: AppContext,
  card: Card,
): { spec: NewProjectSpec } | { missing: string[] } {
  const fields = fieldsSchema.safeParse(card.fields).data ?? fieldsSchema.parse({});
  const defaults = newProjectDefaults(ctx);
  const hosted = ctx.repos.connections.list().filter((c) => HOSTED.includes(c.type));
  const wanted = fields.connection_id || defaults.connection_id;
  const connection = wanted
    ? hosted.find((c) => c.id === wanted)
    : hosted.length === 1
      ? hosted[0]
      : undefined;
  const ownerName = fields.owner || defaults.owner;

  const missing: string[] = [];
  if (!PROJECT_NAME_PATTERN.test(fields.name)) {
    missing.push('Projektname (Buchstaben, Ziffern, . _ -)');
  }
  if (!connection) missing.push('Git-Verbindung');
  if (!owner.safeParse(ownerName).success) missing.push('gültiger Besitzer');
  const needsTemplate = fields.template === 'repo';
  if (
    needsTemplate &&
    (!fields.template_repo || !templateRepo.safeParse(fields.template_repo).success)
  ) {
    missing.push('Vorlagen-Repository (besitzer/name)');
  }
  if (needsTemplate && connection?.type === 'gitlab') {
    missing.push('andere Vorlage (GitLab kann keine)');
  }
  if (!connection || missing.length > 0) return { missing };
  return {
    spec: {
      name: fields.name,
      connection,
      owner: ownerName,
      private: fields.private ?? defaults.private,
      template: fields.template,
      template_repo: needsTemplate ? fields.template_repo : '',
      path: fields.path || null,
    },
  };
}

export function missingForNewProject(ctx: AppContext, card: Card): string[] {
  const found = newProjectSpec(ctx, card);
  return 'missing' in found ? found.missing : [];
}
