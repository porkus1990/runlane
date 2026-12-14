import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../../lib/api.ts';
import { handleFrameMessage, type BridgeHandlers } from './bridge.ts';

export interface PluginFrameProps {
  pluginId: string;
  /** Position of the entry in the manifest's `ui` list. */
  index: number;
  title: string;
  /** Given to the plugin on start; keep it small and free of secrets. */
  context: Record<string, unknown>;
  handlers?: BridgeHandlers;
}

/** One UI entry of a plugin, isolated in a sandboxed frame (opaque origin, no network). */
export function PluginFrame({ pluginId, index, title, context, handlers = {} }: PluginFrameProps) {
  const { t } = useTranslation('plugins');
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(160);
  const document = useQuery({
    queryKey: ['plugins', pluginId, 'ui', index],
    queryFn: () => api<{ html: string }>(`/plugins/${pluginId}/ui/${index}`),
  });
  const current = useRef({ context, handlers });
  useEffect(() => {
    current.current = { context, handlers };
  });

  useEffect(() => {
    const listen = (event: MessageEvent) => {
      const target = frame.current?.contentWindow;
      // Only our own frame; its origin is "null" and therefore says nothing.
      if (!target || event.source !== target) return;
      void handleFrameMessage(event.data, {
        context: { ...current.current.context, plugin_id: pluginId },
        handlers: current.current.handlers,
        post: (message) => target.postMessage(message, '*'),
        resize: setHeight,
      });
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, [pluginId]);

  if (document.error) return <p role="alert">{errorText(t, document.error)}</p>;
  if (!document.data) return null;
  return (
    <iframe
      ref={frame}
      title={title}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={document.data.html}
      className="w-full rounded-control border border-border"
      style={{ height }}
    />
  );
}
