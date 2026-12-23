/**
 * Which plugin tools and connections work in this project once other members work in it
 * (`PUT /api/projects/:id/plugin-grants`, owner only). Only tools of plugins that use a
 * connection need a release.
 */
import type { PluginGrant, Project, PublicConnection } from '@runlane/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { pluginsQuery, type PluginView } from '../plugins/types.ts';

export function PluginRelease({ project }: { project: Project }) {
  const { t } = useTranslation('project');
  const client = useQueryClient();
  const [grant, setGrant] = useState<PluginGrant>(
    project.defaults.plugin_grant ?? { tools: [], connections: [] },
  );
  const plugins = useQuery({
    ...pluginsQuery,
    queryFn: () => api<{ plugins: PluginView[] }>('/plugins'),
  });
  const connections = useQuery({
    queryKey: ['connections'],
    queryFn: () => api<{ connections: PublicConnection[] }>('/connections'),
  });
  const save = useMutation({
    // A connection that no longer exists would make the server refuse the whole release.
    mutationFn: () =>
      api(`/projects/${project.id}/plugin-grants`, {
        method: 'PUT',
        body: {
          tools: grant.tools,
          connections: grant.connections.filter((id) =>
            connections.data?.connections.some((c) => c.id === id),
          ),
        },
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['board'] }),
  });

  const using = (plugins.data?.plugins ?? []).flatMap((plugin) =>
    plugin.enabled && plugin.description?.connections.length ? [plugin.description] : [],
  );
  const tools = using.flatMap((plugin) => plugin.tools.map((tool) => tool.id));
  const types = new Set(using.flatMap((plugin) => plugin.connections.map((c) => c.type)));
  const accounts = (connections.data?.connections ?? []).filter((c) => types.has(c.type));
  const error = plugins.error ?? connections.error ?? save.error;

  const option = (key: keyof PluginGrant, value: string, label: string) => (
    <label key={value} className="flex items-start gap-2 wrap-anywhere">
      <input
        type="checkbox"
        className="mt-1"
        checked={grant[key].includes(value)}
        onChange={(e) =>
          setGrant({
            ...grant,
            [key]: e.target.checked
              ? [...grant[key], value]
              : grant[key].filter((entry) => entry !== value),
          })
        }
      />
      {label}
    </label>
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };

  return (
    <section aria-labelledby="plugin-release" className="flex flex-col gap-3">
      <h3 id="plugin-release" className="font-semibold">
        {t('release.title')}
      </h3>
      <p className="text-sm text-muted">{t('release.hint')}</p>
      {plugins.data && tools.length === 0 ? (
        <p className="text-sm text-muted">{t('release.none')}</p>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-3">
          <fieldset className="flex flex-col gap-2">
            <legend className="font-medium">{t('release.tools')}</legend>
            {tools.map((tool) => option('tools', tool, tool))}
          </fieldset>
          <fieldset className="flex flex-col gap-2">
            <legend className="font-medium">{t('release.connections')}</legend>
            {accounts.length === 0 && (
              <p className="text-sm text-muted">{t('release.noConnections')}</p>
            )}
            {accounts.map((c) => option('connections', c.id, c.name))}
          </fieldset>
          <Button type="submit" variant="secondary" disabled={save.isPending || !connections.data}>
            {t('release.save')}
          </Button>
          {save.isSuccess && (
            <p role="status" className="text-sm text-success">
              {t('saved')}
            </p>
          )}
        </form>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {errorText(t, error)}
        </p>
      )}
    </section>
  );
}
