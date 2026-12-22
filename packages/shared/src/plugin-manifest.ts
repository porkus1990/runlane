/** `werkbank.plugin.json` (PLAN 9.2). */
import { z } from 'zod';
import { approvalLevelSchema } from './common.ts';

export const TOOL_EFFECTS = ['read', 'internal', 'external'] as const;
export const toolEffectSchema = z.enum(TOOL_EFFECTS);
export type ToolEffect = z.infer<typeof toolEffectSchema>;

export const fieldSchema = z.object({
  id: z.string().min(1),
  type: z.enum(['text', 'markdown', 'number', 'boolean', 'select', 'datetime', 'secret']),
  label: z.string().optional(),
  required: z.boolean().optional(),
  options: z.array(z.string()).optional(),
});

const mcpServerSchema = z.union([
  z.strictObject({
    command: z.string().min(1),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).default({}),
  }),
  z.strictObject({
    url: z.url(),
    headers: z.record(z.string(), z.string()).default({}),
  }),
]);

export const pluginManifestSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  name: z.string().min(1),
  version: z.string().regex(/^\d+\.\d+\.\d+/),
  /** Compatible Werkbank versions, e.g. `>=1.0 <2`. */
  werkbank: z.string().min(1),
  connections: z
    .array(
      z.object({
        type: z.string().min(1),
        scopes: z.array(z.string()).optional(),
        label: z.string().optional(),
        /** Only for connection types defined by the plugin itself. */
        fields: z.array(fieldSchema).optional(),
      }),
    )
    .default([]),
  mcp: mcpServerSchema.optional(),
  tools: z
    .record(
      z.string(),
      z.object({
        effect: toolEffectSchema,
        approval_preview: z.enum(['email', 'event', 'diff', 'json']).optional(),
        approval_required: z.literal(true).optional(),
        /** At least one of these Google OAuth scopes must be granted for this tool. */
        google_scopes: z.array(z.string().min(1)).min(1).optional(),
      }),
    )
    .default({}),
  card_kinds: z
    .array(
      z.object({
        id: z.string().min(1),
        label: z.string().min(1),
        fields: z.array(fieldSchema).default([]),
        default_tools: z.array(z.string()).default([]),
        approval_level: approvalLevelSchema.optional(),
        prompt_template: z.string().optional(),
      }),
    )
    .default([]),
  ui: z
    .array(
      z.object({
        slot: z.enum(['page', 'project-tab', 'card-panel']),
        entry: z.string().min(1),
        kinds: z.array(z.string()).optional(),
      }),
    )
    .default([]),
  permissions: z.array(z.string()).default([]),
  /** Only trusted (built-in) plugins may register server hooks. */
  trusted: z.boolean().default(false),
});
export type PluginManifest = z.infer<typeof pluginManifestSchema>;

/** Unknown tools count as `external` (PLAN 9.2). */
export function toolEffect(manifest: PluginManifest, tool: string): ToolEffect {
  return Object.hasOwn(manifest.tools, tool) ? manifest.tools[tool]!.effect : 'external';
}
