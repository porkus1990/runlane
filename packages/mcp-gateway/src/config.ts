/** What one run may use. Built by and for the server process, which runs the gateway (AP 6.7a). */
import { z } from 'zod';
import { approvalLevelSchema, toolEffectSchema } from '@runlane/shared';

/** Name of the gateway in the MCP configuration of a run. */
export const GATEWAY_SERVER_NAME = 'werkbank-plugins';

export const upstreamSchema = z.object({
  /** Plugin id, the prefix of its tool ids. */
  id: z.string(),
  /** Folder of the plugin and working directory of its server. */
  dir: z.string().nullable(),
  /** Built-in plugins are looked up next to the gateway, so another machine finds them too. */
  builtin: z.boolean().default(false),
  /** Private folder of the plugin: HOME and TMPDIR of its server. */
  work_dir: z.string().nullable().optional(),
  server: z.union([
    z.strictObject({
      command: z.string(),
      args: z.array(z.string()),
      /** Already resolved: contains the secrets this plugin needs and nothing else. */
      env: z.record(z.string(), z.string()),
    }),
    z.strictObject({ url: z.url(), headers: z.record(z.string(), z.string()) }),
  ]),
  /** `tools` of the manifest; what is missing here counts as unknown. */
  tools: z.record(
    z.string(),
    z.object({
      effect: toolEffectSchema,
      approval_preview: z.string().optional(),
      approval_required: z.literal(true).optional(),
    }),
  ),
});
export type Upstream = z.infer<typeof upstreamSchema>;

export const gatewayConfigSchema = z.object({
  run_id: z.string(),
  card_id: z.string().nullable(),
  approval_level: approvalLevelSchema,
  /** Tool ids released for the card, e.g. `gmail.send`. Everything else is invisible. */
  tools: z.array(z.string()),
  plugins: z.array(upstreamSchema),
  /** JSONL file with one line per call; `null` writes no file. */
  log_file: z.string().nullable(),
});
export type GatewayConfig = z.infer<typeof gatewayConfigSchema>;
