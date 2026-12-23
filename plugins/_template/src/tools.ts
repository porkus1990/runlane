import { z } from 'zod';
import { defineTool, type PluginServerOptions } from '@runlane/plugin-sdk';
import { exampleConnector } from './example-connector.ts';

export const plugin: PluginServerOptions = {
  name: 'template',
  version: '0.1.0',
  /** Sync connectors by the name in `runlane.plugin.json` ("sync"). */
  connectors: { 'example-board': exampleConnector },
  tools: [
    defineTool({
      name: 'template.hello',
      effect: 'read',
      description: 'Grüßt jemanden.',
      input: z.object({ name: z.string().describe('Wer gegrüßt wird') }),
      run: ({ name }) => `Hallo ${name}!`,
    }),
    defineTool({
      name: 'template.publish',
      effect: 'external',
      description: 'Beispiel für eine Aktion nach außen; sie braucht eine Freigabe.',
      input: z.object({ text: z.string() }),
      run: ({ text }) => ({ published: text }),
    }),
  ],
};
