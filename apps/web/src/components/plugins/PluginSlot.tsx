import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api.ts';
import type { BridgeHandlers } from './bridge.ts';
import { PluginFrame } from './PluginFrame.tsx';
import { pluginsQuery, type PluginView } from './types.ts';

/**
 * All UI entries of enabled plugins for one slot. The card panel and the project view embed it:
 * `<PluginSlot slot="card-panel" kind={card.custom_kind} context={{ card_id }} />`.
 */
export function PluginSlot({
  slot,
  kind,
  context,
  handlers,
}: {
  slot: 'project-tab' | 'card-panel';
  kind?: string | null;
  context: Record<string, unknown>;
  handlers?: BridgeHandlers;
}) {
  const plugins = useQuery({
    ...pluginsQuery,
    queryFn: () => api<{ plugins: PluginView[] }>('/plugins'),
  });
  const entries = (plugins.data?.plugins ?? []).flatMap((plugin) => {
    if (!plugin.enabled || plugin.problem || !plugin.description) return [];
    return plugin.description.ui.flatMap((entry, index) =>
      entry.slot === slot && (!entry.kinds || (kind && entry.kinds.includes(kind)))
        ? [{ id: plugin.plugin_id, name: plugin.description!.name, index }]
        : [],
    );
  });
  return entries.map((entry) => (
    <PluginFrame
      key={`${entry.id}-${entry.index}`}
      pluginId={entry.id}
      index={entry.index}
      title={entry.name}
      context={{ ...context, slot }}
      {...(handlers ? { handlers } : {})}
    />
  ));
}
