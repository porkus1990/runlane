/** The `page` slot of a plugin. */
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { defineRoute } from '../app/route.ts';
import { PluginFrame } from '../components/plugins/PluginFrame.tsx';
import { pluginsQuery, type PluginView } from '../components/plugins/types.ts';
import { api } from '../lib/api.ts';

function PluginPage() {
  const { t } = useTranslation('plugins');
  const { id } = useParams({ strict: false }) as { id: string };
  const plugins = useQuery({
    ...pluginsQuery,
    queryFn: () => api<{ plugins: PluginView[] }>('/plugins'),
  });
  if (!plugins.data) return null;
  const plugin = plugins.data.plugins.find((p) => p.plugin_id === id && p.enabled && !p.problem);
  const pages =
    plugin?.description?.ui.flatMap((entry, index) => (entry.slot === 'page' ? [index] : [])) ?? [];
  if (!plugin?.description || pages.length === 0) return <p>{t('noPage')}</p>;
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">{plugin.description.name}</h1>
      {pages.map((index) => (
        <PluginFrame
          key={index}
          pluginId={id}
          index={index}
          title={plugin.description!.name}
          context={{ slot: 'page' }}
        />
      ))}
    </div>
  );
}

export default defineRoute({ path: '/plugins/$id', component: PluginPage });
