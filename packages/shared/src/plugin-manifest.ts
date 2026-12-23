/** `runlane.plugin.json` (PLAN 9.2); the old name `werkbank.plugin.json` is still read (HR-2). */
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

/** Same list as `CONNECTOR_CAPABILITIES` in `@runlane/sync-sdk` (shared must not depend on it). */
export const SYNC_CONNECTOR_CAPABILITIES = [
  'pull',
  'push',
  'comments',
  'webhook',
  'delete',
] as const;

/** One connector a plugin offers (capability `sync`, SY-9); the connector reports the same data itself. */
export const pluginConnectorSchema = z.strictObject({
  /** Stable machine name, same pattern as `ConnectorDescription.name`. */
  name: z.string().regex(/^[a-z][a-z0-9-]{1,63}$/),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  capabilities: z
    .array(z.enum(SYNC_CONNECTOR_CAPABILITIES))
    .min(1)
    .max(SYNC_CONNECTOR_CAPABILITIES.length),
});
export type PluginConnector = z.infer<typeof pluginConnectorSchema>;

const manifestObjectSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]*$/),
  name: z.string().min(1),
  version: z.string().regex(/^\d+\.\d+\.\d+/),
  /** Compatible Runlane versions, e.g. `>=1.0 <2`. */
  runlane: z.string().min(1).optional(),
  /** Deprecated name of `runlane` (read as an alias, never written). */
  werkbank: z.string().min(1).optional(),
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
  /** Capability `sync`: sync connectors this plugin provides (needs the permission `sync`). */
  sync: z.strictObject({ connectors: z.array(pluginConnectorSchema).min(1).max(10) }).optional(),
  /** Only trusted (built-in) plugins may register server hooks. */
  trusted: z.boolean().default(false),
});

/**
 * Manifest as read from disk: `runlane` wins over the deprecated `werkbank` field; the parsed value
 * only has `runlane`. Exactly one of both must be present.
 */
export const pluginManifestSchema = manifestObjectSchema
  .refine((m) => m.runlane !== undefined || m.werkbank !== undefined, {
    message: 'Das Feld „runlane“ (Versionsbereich) fehlt.',
    path: ['runlane'],
  })
  .transform(({ runlane, werkbank, ...rest }) => ({ ...rest, runlane: (runlane ?? werkbank)! }));
export type PluginManifest = z.infer<typeof pluginManifestSchema>;
/** True if the raw manifest still uses the deprecated `werkbank` range field. */
export function usesLegacyRangeField(raw: unknown): boolean {
  return typeof raw === 'object' && raw !== null && 'werkbank' in raw && !('runlane' in raw);
}

/** Unknown tools count as `external` (PLAN 9.2). */
export function toolEffect(manifest: PluginManifest, tool: string): ToolEffect {
  return Object.hasOwn(manifest.tools, tool) ? manifest.tools[tool]!.effect : 'external';
}
