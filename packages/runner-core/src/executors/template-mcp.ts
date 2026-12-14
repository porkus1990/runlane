/**
 * Hands the MCP servers of a run to a CLI. Input is the `{ mcpServers: { name: … } }` file of the
 * run (the format Claude Code reads); secrets never end up in process arguments or in files inside
 * the work directory.
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { McpStyle } from './template.ts';

const strings = z.record(z.string(), z.string());
const serverSchema = z.union([
  z.object({
    command: z.string(),
    args: z.array(z.string()).default([]),
    env: strings.default({}),
  }),
  z.object({ url: z.string(), headers: strings.default({}) }),
]);
const configSchema = z.object({
  mcpServers: z.record(
    z.string().regex(/^[A-Za-z0-9_-]+$/, 'Name eines MCP-Servers: nur A-Z, 0-9, _ und -'),
    serverSchema,
  ),
});
type Servers = z.infer<typeof configSchema>['mcpServers'];

export interface McpSetup {
  /** Inserted at `{{mcp_args}}`. */
  args: string[];
  env: Record<string, string>;
  cleanup: () => Promise<void>;
}

const nothing = async () => {};

async function readOptional(file: string): Promise<string | null> {
  return readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

/** Gemini resolves `$VAR` in settings, so the file holds names instead of values. */
function withReferences(servers: Servers): { servers: object; env: Record<string, string> } {
  const env: Record<string, string> = {};
  let n = 0;
  const reference = (values: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(values).map(([key, value]) => {
        const variable = `WB_MCP_${n++}`;
        env[variable] = value;
        return [key, `$${variable}`];
      }),
    );
  const entries = Object.entries(servers).map(([name, server]) => [
    name,
    'command' in server
      ? { command: server.command, args: server.args, env: reference(server.env) }
      : { httpUrl: server.url, headers: reference(server.headers) },
  ]);
  return { servers: Object.fromEntries(entries), env };
}

async function settingsFile(
  style: Extract<McpStyle, { format: 'settings-file' }>,
  servers: Servers,
  workdir: string,
): Promise<McpSetup> {
  const file = join(workdir, style.file);
  const before = await readOptional(file);
  const settings = (before ? JSON.parse(before) : {}) as { mcpServers?: object };
  const referenced = withReferences(servers);
  settings.mcpServers = { ...settings.mcpServers, ...referenced.servers };
  const created = await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(settings, null, 2));
  return {
    args: [],
    env: { ...style.env, ...referenced.env },
    async cleanup() {
      if (before !== null) await writeFile(file, before);
      else await rm(created ?? file, { recursive: true, force: true });
    },
  };
}

function opencodeEnv(variable: string, servers: Servers, env: Record<string, string>): McpSetup {
  const config = (env[variable] ? JSON.parse(env[variable]) : {}) as { mcp?: object };
  const mcp = Object.fromEntries(
    Object.entries(servers).map(([name, server]) => [
      name,
      'command' in server
        ? {
            type: 'local',
            command: [server.command, ...server.args],
            environment: server.env,
            enabled: true,
          }
        : { type: 'remote', url: server.url, headers: server.headers, enabled: true },
    ]),
  );
  return {
    args: [],
    env: { [variable]: JSON.stringify({ ...config, mcp: { ...config.mcp, ...mcp } }) },
    cleanup: nothing,
  };
}

/** JSON strings and string arrays are valid TOML values. */
function codexArgs(servers: Servers): McpSetup {
  const args: string[] = [];
  const env: Record<string, string> = {};
  const set = (key: string, value: unknown) => args.push('-c', `${key}=${JSON.stringify(value)}`);
  const share = (variable: string, value: string) => {
    if (env[variable] !== undefined && env[variable] !== value) {
      throw new Error(`MCP-Server brauchen verschiedene Werte für die Variable ${variable}.`);
    }
    env[variable] = value;
  };
  let n = 0;
  for (const [name, server] of Object.entries(servers)) {
    const key = `mcp_servers.${name}`;
    if ('command' in server) {
      set(`${key}.command`, server.command);
      set(`${key}.args`, server.args);
      for (const [variable, value] of Object.entries(server.env)) share(variable, value);
      if (Object.keys(server.env).length) set(`${key}.env_vars`, Object.keys(server.env));
    } else {
      set(`${key}.url`, server.url);
      for (const [header, value] of Object.entries(server.headers)) {
        const variable = `WB_MCP_${n++}`;
        share(variable, value);
        set(`${key}.env_http_headers.${JSON.stringify(header)}`, variable);
      }
    }
    // Without this `codex exec` rejects every MCP call; approvals are the job of the Werkbank proxy.
    set(`${key}.default_tools_approval_mode`, 'approve');
  }
  return { args, env, cleanup: nothing };
}

export async function setupMcp(
  style: McpStyle,
  configPath: string,
  workdir: string,
  env: Record<string, string>,
): Promise<McpSetup> {
  if (style.format === 'config-file') {
    const args = style.args.map((arg) => arg.replaceAll('{{mcp_config}}', () => configPath));
    return { args, env: {}, cleanup: nothing };
  }
  const { mcpServers } = configSchema.parse(JSON.parse(await readFile(configPath, 'utf8')));
  switch (style.format) {
    case 'settings-file':
      return settingsFile(style, mcpServers, workdir);
    case 'opencode-env':
      return opencodeEnv(style.variable, mcpServers, env);
    case 'codex-args':
      return codexArgs(mcpServers);
  }
}
