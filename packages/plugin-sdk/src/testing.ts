/** Test helper: runs a plugin's MCP server in-process and compares it with its manifest. */
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createPluginServer, type PluginServerOptions } from './tools.ts';

export async function connectPlugin(options: PluginServerOptions): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'plugin-test', version: '1.0.0' });
  await createPluginServer(options).connect(serverSide);
  await client.connect(clientSide);
  return client;
}
