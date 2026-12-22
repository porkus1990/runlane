import { useConfirm } from '../Confirmation.tsx';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { PublicConnection } from '@werkbank/shared';
import { api, errorText } from '../../lib/api.ts';
import { AddForm, ProviderConnections } from '../../settings/connections.tsx';
import google, { AddGoogleClient } from '../../settings/google.tsx';
import { Entry } from '../../settings/plugins.tsx';
import { connectionsKey } from '../connections/ConnectionAccount.tsx';
import { pluginsQuery, type PluginView } from '../plugins/types.ts';
import { ProviderActionsLink } from './Connect.tsx';

const Google = google.component;

function GoogleSetup({
  plugin,
  accounts,
}: {
  plugin: PluginView | undefined;
  accounts: PublicConnection[];
}) {
  const { t } = useTranslation('service');
  const redirect = useQuery({
    queryKey: ['google'],
    queryFn: () => api<{ redirect_uri: string; scopes: string[] }>('/google'),
  });
  return (
    <>
      {!plugin && <p role="alert">{t('missingPlugin')}</p>}
      {plugin && (!plugin.enabled || plugin.problem) && (
        <div className="editor">
          <ul>
            <Entry key={plugin.description?.digest} plugin={plugin} />
          </ul>
        </div>
      )}
      {accounts.length ? (
        <div className="editor">
          <Google />
        </div>
      ) : (
        <>
          <p>{t('oauth')}</p>
          <label>
            {t('google:redirect.label')}
            <input
              readOnly
              value={redirect.data?.redirect_uri ?? ''}
              onFocus={(event) => event.target.select()}
            />
          </label>
          {redirect.error && <p role="alert">{errorText(t, redirect.error)}</p>}
          <AddGoogleClient workspace />
        </>
      )}
    </>
  );
}

// GitHub credentials belong to a single connection. Gmail and Calendar instead
// share a Google client, so the primary action only disables the selected plugin.
export function ServiceAccount({
  type,
  accounts,
  plugin,
  close,
}: {
  type: 'github' | 'google';
  accounts: PublicConnection[];
  plugin: PluginView | undefined;
  close: () => void;
}) {
  const { t } = useTranslation('service');
  const ask = useConfirm();
  const client = useQueryClient();
  const [manage, setManage] = useState(false);
  const github = type === 'github';
  const scopes =
    plugin?.description?.connections.find((item) => item.type === 'google')?.scopes ?? [];
  const active = github
    ? accounts.length === 1 && accounts[0]?.status === 'ok'
    : plugin?.enabled &&
      !plugin.problem &&
      scopes.length > 0 &&
      accounts.some(
        (account) =>
          account.status === 'ok' && scopes.every((scope) => account.scopes.includes(scope)),
      );
  const disconnect = useMutation({
    mutationFn: async () => {
      if (github && accounts.length === 1) {
        await api('/connections/' + accounts[0]!.id, { method: 'DELETE' });
      } else if (!github && plugin?.enabled) {
        await api('/plugins/' + plugin.plugin_id + '/disable', { method: 'POST' });
      } else throw new Error(t('changed'));
    },
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: connectionsKey }),
        client.invalidateQueries(pluginsQuery),
        client.invalidateQueries({ queryKey: ['google'] }),
      ]);
      close();
    },
  });
  const primary = (
    <button
      type="button"
      className="btn primary submit"
      disabled={disconnect.isPending}
      onClick={async () => {
        if (
          !github ||
          (await ask(t('connections:actions.confirmDelete', { name: accounts[0]!.name })))
        )
          disconnect.mutate();
      }}
    >
      {t(github ? 'disconnectGithub' : 'workspace:disconnectService')}
    </button>
  );

  return (
    <>
      {active && !manage ? (
        <p className="wrap-anywhere">
          {github ? t('github', { name: accounts[0]!.name }) : t('google')}{' '}
          <button
            type="button"
            className="service-details"
            disabled={disconnect.isPending}
            onClick={() => setManage(true)}
          >
            {t('manage')}
          </button>
        </p>
      ) : (
        <>
          {github ? (
            accounts.length ? (
              <div className="editor">
                <ProviderConnections type="github" accounts={accounts} />
              </div>
            ) : (
              <AddForm type="github" workspace />
            )
          ) : (
            <GoogleSetup plugin={plugin} accounts={accounts} />
          )}
          <ProviderActionsLink type={type} close={close} />
        </>
      )}
      {disconnect.error && <p role="alert">{errorText(t, disconnect.error)}</p>}
      {(github ? active && !manage : plugin?.enabled) && primary}
    </>
  );
}
