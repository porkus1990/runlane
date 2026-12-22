/** The `page` slot of a plugin. */
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/Button.tsx';
import { Glyph } from '../components/Glyph.tsx';
import { Panel } from '../components/Panel.tsx';
import { PluginFrame } from '../components/plugins/PluginFrame.tsx';
import { pluginsQuery, type PluginView } from '../components/plugins/types.ts';
import { api, errorText } from '../lib/api.ts';
import { meQuery } from '../lib/auth.ts';
import '../styles/project-tools.css';

function PluginPage() {
  const { t } = useTranslation('plugins');
  const { id } = useParams({ strict: false }) as { id: string };
  const owner = useQuery(meQuery).data?.role === 'owner';
  const plugins = useQuery({
    ...pluginsQuery,
    queryFn: () => api<{ plugins: PluginView[] }>('/plugins'),
  });
  const plugin = plugins.data?.plugins.find(
    (p) => p.plugin_id === id && p.enabled && !p.problem,
  )?.description;
  const pages = plugin?.ui.flatMap((entry, index) => (entry.slot === 'page' ? [index] : [])) ?? [];
  return (
    <div className="project-tool">
      <header className="project-tool-heading">
        {owner && (
          <nav className="project-tool-nav">
            <Link to="/settings" hash="settings-plugins">
              <Glyph name="ArrowLeft" size={16} />
              {t('title')}
            </Link>
          </nav>
        )}
        <div className="project-tool-bar">
          <h1>{plugin?.name ?? t('title')}</h1>
          {plugin && <span className="project-tool-meta">v{plugin.version}</span>}
        </div>
      </header>
      {plugins.isPending ? (
        <p role="status">{t('common:loading')}</p>
      ) : plugins.error ? (
        <p role="alert">
          {errorText(t, plugins.error)}
          <Button variant="secondary" onClick={() => void plugins.refetch()}>
            {t('common:failure.retry')}
          </Button>
        </p>
      ) : !plugin || pages.length === 0 ? (
        <Panel>
          <p className="project-tool-empty">
            <Glyph name="Blocks" size={23} />
            {t('noPage')}
          </p>
        </Panel>
      ) : (
        pages.map((index) => (
          <PluginFrame
            key={index}
            pluginId={id}
            index={index}
            title={plugin.name}
            context={{ slot: 'page' }}
          />
        ))
      )}
    </div>
  );
}

export default PluginPage;
