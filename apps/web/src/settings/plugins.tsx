import { useConfirm } from '../components/Confirmation.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import {
  pluginsQuery,
  type PluginDescription,
  type PluginView,
} from '../components/plugins/types.ts';
import { api, errorText } from '../lib/api.ts';

const EFFECT_STYLE = { read: 'text-success', internal: 'text-warning', external: 'text-danger' };
const SOURCES = ['local-path', 'npm', 'git'] as const;

/** Everything the user confirms when enabling: program, connections, permissions, tools. */
function Details({ plugin }: { plugin: PluginDescription }) {
  const { t } = useTranslation('plugins');
  return (
    <dl className="flex flex-col gap-2 text-sm">
      {plugin.server && (
        <div>
          <dt className="font-medium">{'url' in plugin.server ? t('contacts') : t('runs')}</dt>
          <dd>
            <code className="break-all">
              {'url' in plugin.server ? plugin.server.url : plugin.server.command}
            </code>
            {'env' in plugin.server && plugin.server.env.length > 0 && (
              <p>
                {t('env')}: {plugin.server.env.join(', ')}
              </p>
            )}
          </dd>
        </div>
      )}
      {plugin.connections.length > 0 && (
        <div>
          <dt className="font-medium">{t('connections')}</dt>
          <dd>
            {plugin.connections.map((c) => (
              <p key={c.type} className="break-all">
                {c.type} {c.scopes?.join(', ')}
              </p>
            ))}
          </dd>
        </div>
      )}
      <div>
        <dt className="font-medium">{t('permissions')}</dt>
        <dd>{plugin.permissions.length > 0 ? plugin.permissions.join(', ') : t('none')}</dd>
      </div>
      <div>
        <dt className="font-medium">{t('tools')}</dt>
        <dd>
          {plugin.tools.length === 0 && t('none')}
          <ul>
            {plugin.tools.map((tool) => (
              <li key={tool.id} className="flex flex-wrap justify-between gap-x-3">
                <code>{tool.id}</code>
                <span className={EFFECT_STYLE[tool.effect]}>{t(`effect.${tool.effect}`)}</span>
              </li>
            ))}
          </ul>
        </dd>
      </div>
    </dl>
  );
}

export function Entry({ plugin }: { plugin: PluginView }) {
  const { t } = useTranslation('plugins');
  const ask = useConfirm();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const done = () => {
    setOpen(false);
    setAccepted(false);
    return Promise.all([
      queryClient.invalidateQueries(pluginsQuery),
      queryClient.invalidateQueries({ queryKey: ['google'] }),
    ]);
  };
  const action = useMutation({
    mutationFn: async (kind: 'install' | 'enable' | 'disable' | 'remove') => {
      const path = `/plugins/${plugin.plugin_id}`;
      if (kind === 'install') {
        const body = { source: plugin.source, location: plugin.location };
        return api('/plugins', { method: 'POST', body });
      }
      if (kind === 'remove') return api(path, { method: 'DELETE' });
      if (kind === 'disable') return api(`${path}/disable`, { method: 'POST' });
      const { digest, permissions } = plugin.description!;
      return api(`${path}/enable`, { method: 'POST', body: { digest, permissions } });
    },
    onSettled: done,
  });
  const description = plugin.description;
  const active = plugin.enabled && !plugin.problem;

  return (
    <li className="flex flex-col gap-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <strong>{description?.name ?? plugin.plugin_id}</strong>
        <span className="text-sm text-muted">
          {description?.version} · {t(`source.${plugin.source}`)} ·{' '}
          {t(active ? 'state.enabled' : plugin.installed ? 'state.disabled' : 'state.available')}
        </span>
        {active && description?.ui.some((entry) => entry.slot === 'page') && (
          <Link to={`/plugins/${plugin.plugin_id}` as '/'} className="text-accent underline">
            {t('open')}
          </Link>
        )}
      </div>
      {plugin.problem && (
        <p role="alert" className="text-sm text-danger">
          {t(`problem.${plugin.problem.code}`)} {plugin.problem.message}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {!plugin.installed && description && (
          <Button onClick={() => action.mutate('install')}>{t('install')}</Button>
        )}
        {plugin.installed && !active && description && (
          <Button onClick={() => setOpen(!open)} aria-expanded={open}>
            {t('review')}
          </Button>
        )}
        {active && (
          <Button variant="secondary" onClick={() => action.mutate('disable')}>
            {t('disable')}
          </Button>
        )}
        {plugin.installed && (
          <Button
            variant="ghost"
            onClick={async () => {
              if (await ask(t('confirmRemove'))) action.mutate('remove');
            }}
          >
            {t('remove')}
          </Button>
        )}
      </div>
      {open && description && (
        <div className="flex flex-col gap-3 rounded-control bg-surface-2 p-3">
          <Details plugin={description} />
          <p className="text-sm">{t('warning')}</p>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={accepted}
              onChange={(event) => setAccepted(event.target.checked)}
            />
            {t('accept')}
          </label>
          <Button
            className="self-start"
            disabled={!accepted || action.isPending}
            onClick={() => action.mutate('enable')}
          >
            {t('enable')}
          </Button>
        </div>
      )}
      {action.error && (
        <p role="alert" className="text-sm text-danger">
          {errorText(t, action.error)}
        </p>
      )}
    </li>
  );
}

function AddPlugin() {
  const { t } = useTranslation('plugins');
  const queryClient = useQueryClient();
  const [source, setSource] = useState<(typeof SOURCES)[number]>('local-path');
  const [location, setLocation] = useState('');
  // Installs disabled; the confirmation with all details follows in the list.
  const install = useMutation({
    mutationFn: () => api('/plugins', { method: 'POST', body: { source, location } }),
    onSuccess: () => {
      setLocation('');
      return queryClient.invalidateQueries(pluginsQuery);
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    install.mutate();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 border-t border-border pt-3">
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        {t('from')}
        <select
          className="min-h-11 rounded-control border border-border bg-bg px-3"
          value={source}
          onChange={(event) => setSource(event.target.value as typeof source)}
        >
          {SOURCES.map((value) => (
            <option key={value} value={value}>
              {t(`source.${value}`)}
            </option>
          ))}
        </select>
      </label>
      <Field
        label={t('location')}
        hint={t(`hint.${source}`)}
        value={location}
        required
        onChange={(event) => setLocation(event.target.value)}
      />
      <Button type="submit" className="self-start" disabled={install.isPending}>
        {t('install')}
      </Button>
      {install.error && (
        <p role="alert" className="text-sm text-danger">
          {errorText(t, install.error)}
        </p>
      )}
    </form>
  );
}

function Plugins() {
  const { t } = useTranslation('plugins');
  const plugins = useQuery({
    ...pluginsQuery,
    queryFn: () => api<{ plugins: PluginView[] }>('/plugins'),
  });
  if (plugins.error) return <p role="alert">{errorText(t, plugins.error)}</p>;
  if (!plugins.data) return null;
  return (
    <>
      <p className="text-sm text-muted">{t('intro')}</p>
      <ul className="flex flex-col gap-3">
        {plugins.data.plugins.map((plugin) => (
          <Entry key={plugin.plugin_id} plugin={plugin} />
        ))}
      </ul>
      {plugins.data.plugins.length === 0 && <p className="text-muted">{t('empty')}</p>}
      <AddPlugin />
    </>
  );
}

export default defineSection({
  ownerOnly: true,
  titleKey: 'plugins:title',
  order: 40,
  component: Plugins,
});
