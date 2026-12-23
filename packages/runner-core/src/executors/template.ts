/**
 * Declarative CLI executor templates (PLAN 6.4): a new CLI agent is a JSON file, no code. The
 * format is documented in `README.md` next to this file.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

/** Dot path into a JSON line (`part.state.output`); `a|b` takes the first present, `a+b` joins. */
const path = z.string().min(1);
/** All entries must match; a list of values means "one of". */
const scalar = z.union([z.string(), z.number(), z.boolean()]);
const match = z.record(z.string(), z.union([scalar, z.array(scalar)]));

const toolFields = { id: path, name: path, input: path.optional() };
const resultFields = { id: path, output: path.optional(), failed_when: match.optional() };

const ruleSchema = z.discriminatedUnion('emit', [
  z.strictObject({ emit: z.literal('session'), when: match, id: path }),
  z.strictObject({
    emit: z.literal('message'),
    when: match,
    text: path,
    /** Fragments of one message; joined until something else happens. */
    delta: z.boolean().optional(),
  }),
  z.strictObject({ emit: z.literal('tool_call'), when: match, ...toolFields }),
  z.strictObject({ emit: z.literal('tool_result'), when: match, ...resultFields }),
  /** One line that carries call and result. */
  z.strictObject({ emit: z.literal('tool'), when: match, ...toolFields, ...resultFields }),
  /** Values of several matching lines are added up. */
  z.strictObject({
    emit: z.literal('usage'),
    when: match,
    input_tokens: path.optional(),
    output_tokens: path.optional(),
    cache_read_tokens: path.optional(),
    cache_write_tokens: path.optional(),
    cost_usd: path.optional(),
    duration_ms: path.optional(),
  }),
  z.strictObject({
    emit: z.literal('error'),
    when: match,
    text: path,
    /** A fatal error fails the run even if the process exits with 0. */
    fatal: z.boolean().optional(),
  }),
  /** The CLI reported a finished answer, see `require_done`. */
  z.strictObject({ emit: z.literal('done'), when: match }),
]);
export type Rule = z.infer<typeof ruleSchema>;

const mcpSchema = z.discriminatedUnion('format', [
  /** `{ mcpServers }` JSON merged into a file below the work directory, restored after the run. */
  z.strictObject({
    format: z.literal('settings-file'),
    file: z.string().regex(/^(?!\/)(?!.*\.\.).+$/, 'relative path without ".."'),
    env: z.record(z.string(), z.string()).optional(),
  }),
  /** opencode config (`mcp` key) in an environment variable. */
  z.strictObject({ format: z.literal('opencode-env'), variable: z.string().min(1) }),
  /** Codex `-c mcp_servers.…` overrides, inserted at `{{mcp_args}}`. */
  z.strictObject({ format: z.literal('codex-args') }),
  /** Arguments with `{{mcp_config}}` (path of the `{ mcpServers }` file), at `{{mcp_args}}`. */
  z.strictObject({ format: z.literal('config-file'), args: z.array(z.string()).min(1) }),
]);
export type McpStyle = z.infer<typeof mcpSchema>;

const modelListSchema = z.strictObject({
  /** Fixed entries. */
  static: z.array(z.strictObject({ id: z.string(), label: z.string() })).optional(),
  /** Arguments that make the CLI print its models. */
  command: z.array(z.string()).optional(),
  /** Output lines: regex, group 1 is the model id. */
  pattern: z.string().optional(),
  /** Output is JSON: where the list is and which fields to use. */
  json: z
    .strictObject({ list: path, id: path, label: path.optional(), where: match.optional() })
    .optional(),
});

export const templateSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  label: z.string().min(1),
  command: z.string().min(1),
  version_args: z.array(z.string()).default(['--version']),
  /**
   * For a CLI that runs without a sandbox and without asking: its runs only start if this variable
   * of the runner is `1`.
   */
  opt_in: z.strictObject({ env: z.string().regex(/^(RUNLANE|WERKBANK)_[A-Z0-9_]+$/) }).optional(),
  /**
   * A nested list is a group that is left out if one of its placeholders is empty. Placeholders:
   * `{{prompt}}`, `{{workdir}}`, `{{git_dir}}`, `{{git_common_dir}}`; `{{model_args}}`,
   * `{{resume_args}}` and `{{mcp_args}}` must stand alone.
   */
  args: z.array(z.union([z.string(), z.array(z.string())])),
  model_args: z.array(z.string()).default([]),
  resume_args: z.array(z.string()).default([]),
  prompt: z.enum(['stdin', 'arg']).default('stdin'),
  env: z.record(z.string(), z.string()).default({}),
  output: z.enum(['jsonl', 'text']),
  rules: z.array(ruleSchema).default([]),
  /** Fail a run that exits with 0 without a `done` line. */
  require_done: z.boolean().default(false),
  /** The CLI counts tokens of the whole session: no token numbers for resumed runs. */
  usage_cumulative_on_resume: z.boolean().default(false),
  exit_reasons: z.record(z.string(), z.string()).default({}),
  mcp: z.union([z.literal(false), mcpSchema]).default(false),
  /** `true` if one of the variables is set, else the exit code of `command`, else unknown. */
  auth: z
    .strictObject({
      env: z.array(z.string()).default([]),
      command: z.array(z.string()).optional(),
    })
    .prefault({}),
  models: modelListSchema.prefault({}),
  /** Where the flags come from. */
  sources: z.array(z.string()).default([]),
  /** What could not be verified. */
  unverified: z.array(z.string()).default([]),
});
export type CliTemplate = z.infer<typeof templateSchema>;

/** Reads `*.json` from a folder; broken files are reported and skipped. */
export function loadTemplates(dir: string, warn: (message: string) => void): CliTemplate[] {
  let files: string[];
  try {
    files = readdirSync(dir).filter((file) => file.endsWith('.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      warn(`Executor-Vorlagen in ${dir} nicht lesbar: ${(error as Error).message}`);
    }
    return [];
  }
  return files.sort().flatMap((file) => {
    try {
      return [templateSchema.parse(JSON.parse(readFileSync(join(dir, file), 'utf8')))];
    } catch (error) {
      const detail =
        error instanceof z.ZodError ? z.prettifyError(error) : (error as Error).message;
      warn(`Executor-Vorlage ${join(dir, file)} ist ungültig und wird übersprungen:\n${detail}`);
      return [];
    }
  });
}
