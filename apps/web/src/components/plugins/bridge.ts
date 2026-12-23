/** Host side of the postMessage bridge to a plugin frame. */
import { BRIDGE_VERSION, type FrameMessage, type HostMessage } from '@runlane/plugin-sdk/ui-bridge';

export type BridgeHandlers = Record<string, (params: unknown) => unknown>;

export interface BridgeOptions {
  context: unknown;
  /** Everything a plugin may ask for; unknown methods are refused. */
  handlers: BridgeHandlers;
  post: (message: HostMessage) => void;
  resize: (height: number) => void;
}

const MAX_HEIGHT = 4000;

export async function handleFrameMessage(data: unknown, options: BridgeOptions): Promise<void> {
  if (typeof data !== 'object' || data === null) return;
  const message = data as FrameMessage;
  // `werkbank` is the field name of the Werkbank era; frames of that kind are still understood.
  const version = message.runlane ?? (message as { werkbank?: number }).werkbank;
  if (version !== BRIDGE_VERSION) return;
  switch (message.type) {
    case 'ready':
      return options.post({ runlane: 1, type: 'init', context: options.context });
    case 'resize': {
      const height = Number(message.height);
      if (height > 0) options.resize(Math.min(height, MAX_HEIGHT));
      return;
    }
    case 'request': {
      const { id, method, params } = message;
      try {
        if (!Object.hasOwn(options.handlers, method)) throw new Error('unknown method');
        const result = await options.handlers[method]!(params);
        options.post({ runlane: 1, type: 'response', id, ok: true, result });
      } catch (error) {
        options.post({
          runlane: 1,
          type: 'response',
          id,
          ok: false,
          error: (error as Error).message,
        });
      }
    }
  }
}
