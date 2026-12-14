/**
 * Helpers for the MCP server of a plugin. API of `@modelcontextprotocol/server` 2.5
 * (https://ts.sdk.modelcontextprotocol.io/v2/): `McpServer.registerTool` and `serveStdio`, which
 * also serves 2025-era clients.
 */
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import type { z } from 'zod';
import type { ToolEffect } from '@werkbank/shared';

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
}

export function createPluginServer({ name, version, tools }: PluginServerOptions): McpServer {
  const server = new McpServer({ name, version });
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
