/**
 * Connection to the MCP server of one plugin, with `@modelcontextprotocol/client` 2.5. The stdio
 * child gets `pluginEnvironment` (allowlist, private HOME/TMPDIR, manifest variables).
 */
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { Upstream } from './config.ts';
import { pluginEnvironment } from './sandbox-env.ts';
import { resolveTokens } from './token.ts';

const BUILTIN_DIR = fileURLToPath(new URL('../../../plugins', import.meta.url));

export async function connectUpstream(
  plugin: Upstream,
  onStderr: (text: string) => void,
): Promise<Client> {
  const client = new Client({ name: 'runlane-gateway', version: '0.1.0' });
  if ('url' in plugin.server) {
    const headers = await resolveTokens(plugin.server.headers, { renew: false });
    const transport = new StreamableHTTPClientTransport(new URL(plugin.server.url), {
      requestInit: { headers },
    });
    await client.connect(transport);
    return client;
  }
  const { command, args } = plugin.server;
  // Only the allowlist plus what the manifest asked for; never the environment of the server.
  const env = pluginEnvironment(
    process.env,
    await resolveTokens(plugin.server.env, { renew: true }),
    plugin.work_dir ?? null,
  );
  const cwd = plugin.builtin ? join(BUILTIN_DIR, plugin.id) : plugin.dir;
  const transport = new StdioClientTransport({
    command: command === 'node' ? process.execPath : command,
    args,
    env,
    stderr: 'pipe',
    ...(cwd ? { cwd } : {}),
  });
  transport.stderr?.on('data', (chunk: Buffer) => onStderr(chunk.toString('utf8')));
  await client.connect(transport);
  return client;
}
