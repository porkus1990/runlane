/**
 * Helpers for the MCP server of a plugin. API of `@modelcontextprotocol/server` 2.5
 * (https://ts.sdk.modelcontextprotocol.io/v2/): `McpServer.registerTool` and `serveStdio`, which
 * also serves 2025-era clients.
 */
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import type { z } from 'zod';
import type { ToolEffect } from '@runlane/shared';
import { createConnectorHandlers, type ConnectorMap } from './connector.ts';
import {
  SYNC_ABORT_TOOL,
  SYNC_RESUME_TOOL,
  SYNC_START_TOOL,
  syncAbortArgsSchema,
  syncResumeArgsSchema,
  syncStartArgsSchema,
} from './sync-bridge.ts';

export interface PluginTool<Input extends z.ZodObject = z.ZodObject> {
  name: string;
  /** Must match the manifest; the gateway enforces the manifest, not this value. */
  effect: ToolEffect;
  description: string;
  input: Input;
  /** A string becomes the text result, anything else is returned as JSON. */
  run(args: z.output<Input>): unknown;
}

export function defineTool<Input extends z.ZodObject>(tool: PluginTool<Input>): PluginTool<Input> {
  return tool;
}

export interface PluginServerOptions {
  name: string;
  version: string;
  tools: PluginTool[];
  /** Sync connectors by name (capability `sync`); they are served through the internal `runlane_sync_*` tools. */
  connectors?: ConnectorMap;
}

export function createPluginServer({
  name,
  version,
  tools,
  connectors,
}: PluginServerOptions): McpServer {
  const server = new McpServer({ name, version });
  if (connectors) registerConnectorTools(server, connectors);
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.input,
        annotations: { readOnlyHint: tool.effect === 'read' },
      },
      async (args: unknown) => {
        const result = await tool.run(args as Record<string, unknown>);
        const text = typeof result === 'string' ? result : JSON.stringify(result ?? null);
        return { content: [{ type: 'text' as const, text }] };
      },
    );
  }
  return server;
}

/** Entry point of a plugin's `mcp.ts`. */
export function servePlugin(options: PluginServerOptions): void {
  serveStdio(() => createPluginServer(options));
}

const asText = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
});

/** The bridge tools of `sync-bridge.ts`; the server calls them, the manifest does not list them. */
function registerConnectorTools(server: McpServer, connectors: ConnectorMap): void {
  const handlers = createConnectorHandlers(connectors);
  const loose = (schema: z.ZodType) => schema as unknown as z.ZodObject;
  server.registerTool(
    SYNC_START_TOOL,
    { description: 'Internal: starts a connector call.', inputSchema: loose(syncStartArgsSchema) },
    async (args: unknown) => asText(await handlers.start(args)),
  );
  server.registerTool(
    SYNC_RESUME_TOOL,
    {
      description: 'Internal: answers a request of a connector call.',
      inputSchema: loose(syncResumeArgsSchema),
    },
    async (args: unknown) => asText(await handlers.resume(args)),
  );
  server.registerTool(
    SYNC_ABORT_TOOL,
    { description: 'Internal: aborts a connector call.', inputSchema: loose(syncAbortArgsSchema) },
    async (args: unknown) => asText(handlers.abort(args)),
  );
}
