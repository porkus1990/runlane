/** A `Connector` that forwards every call to a plugin process through the bridge (SY-9). */
import type { Upstream } from '@runlane/mcp-gateway';
import type { PluginConnector } from '@runlane/shared';
import {
  SyncError,
  capabilityMismatches,
  connectorDescriptionSchema,
  type BoardPage,
  type Connector,
  type ConnectorContext,
  type ConnectorDescription,
  type PullPage,
  type ChangeResult,
  type AddCommentResult,
  type WebhookVerdict,
} from '@runlane/sync-sdk';
import { PluginBridgeError, type PluginBridge } from './plugin-bridge.ts';
import type { SyncMethod } from '@runlane/plugin-sdk';

export interface PluginConnectorSpec {
  bridge: PluginBridge;
  upstream: Upstream;
  /** `permissions` of the confirmed manifest. */
  permissions: readonly string[];
  /** What the manifest declares; the plugin must report the same. */
  declared: PluginConnector;
  /** Configuration of the source; validated by the plugin's connector. */
  config: unknown;
  timeoutMs?: number;
}

const noNetwork: typeof fetch = () => Promise.reject(new TypeError('no network'));

/**
 * Asks the plugin to describe the connector (no credentials, no network), checks that it matches the manifest and
 * returns a connector whose calls go to the plugin. `invalid_config` of the plugin surfaces here.
 */
export async function createPluginConnector(spec: PluginConnectorSpec): Promise<Connector> {
  const { bridge, upstream, permissions, declared, config } = spec;
  const timeoutMs = spec.timeoutMs;
  const base = { upstream, permissions, connector: declared.name, config };

  const description = connectorDescriptionSchema.parse(
    await bridge({
      ...base,
      method: 'describe',
      input: null,
      fetch: noNetwork,
      credentials: {},
      signal: new AbortController().signal,
      ...(timeoutMs ? { timeoutMs } : {}),
    }).catch((error: unknown) => {
      if (error instanceof SyncError) throw error;
      throw new PluginBridgeError('plugin_response_invalid');
    }),
  ) satisfies ConnectorDescription;
  const same =
    description.name === declared.name &&
    description.version === declared.version &&
    [...description.capabilities].sort().join() === [...declared.capabilities].sort().join();
  if (!same) throw new PluginBridgeError('plugin_response_invalid');

  const run = <T>(method: SyncMethod, input: unknown, ctx: ConnectorContext): Promise<T> =>
    bridge({
      ...base,
      method,
      input,
      fetch: ctx.fetch,
      credentials: ctx.credentials,
      signal: ctx.signal,
      ...(timeoutMs ? { timeoutMs } : {}),
    }) as Promise<T>;

  const caps = new Set(description.capabilities);
  const connector: Connector = {
    describe: () => description,
    listBoards: (input, ctx) => run<BoardPage>('listBoards', input, ctx),
    pull: (input, ctx) => run<PullPage>('pull', input, ctx),
    ...(caps.has('push') ? { push: (input, ctx) => run<ChangeResult[]>('push', input, ctx) } : {}),
    ...(caps.has('comments')
      ? { addComment: (input, ctx) => run<AddCommentResult>('addComment', input, ctx) }
      : {}),
    ...(caps.has('webhook')
      ? { verifyWebhook: (input, ctx) => run<WebhookVerdict>('verifyWebhook', input, ctx) }
      : {}),
  };
  if (capabilityMismatches(connector).length > 0)
    throw new PluginBridgeError('plugin_response_invalid');
  return connector;
}
