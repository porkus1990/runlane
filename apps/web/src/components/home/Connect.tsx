import { useConfirm } from '../Confirmation.tsx';
import { useState, type ReactNode } from 'react';
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import type { PublicConnection } from '@werkbank/shared';
import { formatDateTime } from '../../i18n/format.ts';
import { api, errorText } from '../../lib/api.ts';
import { Dialog } from '../Dialog.tsx';
import { Field } from '../Field.tsx';
import { Select } from '../Select.tsx';
import {
  ConnectionAccess,
  connectionsKey,
  useInvalidateConnections,
  workspaceProviderTypes,
} from '../connections/ConnectionAccount.tsx';
import { SentryTargetFields, type SentryTarget } from '../connections/SentryTargetFields.tsx';
import './Connect.css';

export function ProviderActionsLink({ type, close }: { type: string; close: () => void }) {
  const { t } = useTranslation('flows');
  const hash = type === 'github' || type === 'n8n' ? 'settings-automation-links' : 'settings-flows';
  return (
    <p className="tiny">
      <Link to="/settings" hash={hash} className="underline" onClick={close}>
        {t('actions')}
      </Link>
    </p>
  );
}

type Tool = (typeof workspaceProviderTypes)[number];
type Accounts = { connections: PublicConnection[] };
type Saved = { connection: PublicConnection };
type Draft = {
  name?: string;
  tenant?: string;
  email?: string;
  secret?: string;
} & Partial<SentryTarget>;
const hosts = { jira: '.atlassian.net', n8n: '.app.n8n.cloud' } as const;
const tenantPattern = String.raw`[A-Za-z0-9](?:[A-Za-z0-9\-]{0,61}[A-Za-z0-9])?`;
const configString = (
  account: PublicConnection | undefined,
  field: 'tenant' | 'email' | keyof SentryTarget,
) => {
  const value = account?.config[field];
  return typeof value === 'string' ? value : '';
};

function CheckStatus({ account }: { account: PublicConnection }) {
  const { t } = useTranslation('connector');
  if (account.status === 'ok')
    return (
      <p role="status" className="live-connector__verified">
        {t('connections:access.readVerified')}
      </p>
    );
  if (account.status === 'unchecked')
    return <p role="status">{t('connections:access.unchecked')}</p>;
  const check = account.config['last_check'];
  const code = check && typeof check === 'object' && 'code' in check ? check.code : null;
  const message =
    code === 'invalid_token' ||
    code === 'forbidden' ||
    code === 'unreachable' ||
    code === 'rate_limited'
      ? t(`connections:check.${code}`)
      : t('unverified');
  return (
    <p role="alert" className="live-connector__error">
      {message}
    </p>
  );
}

export function Connect({
  type,
  name,
  icon,
  accounts,
  close,
}: {
  type: Tool;
  name: string;
  icon: ReactNode;
  accounts: PublicConnection[];
  close: () => void;
}) {
  const { t } = useTranslation('connector');
  const ask = useConfirm();
  const client = useQueryClient();
  const invalidate = useInvalidateConnections();
  const [selectedId, setSelectedId] = useState(accounts[0]?.id);
  const [draft, setDraft] = useState<Draft>({});
  const account = accounts.find(({ id }) => id === selectedId) ?? accounts[0];
  const host = type === 'jira' || type === 'n8n' ? hosts[type] : undefined;
  const storedTenant = configString(account, 'tenant');
  const storedEmail = configString(account, 'email');
  const label = draft.name ?? account?.name ?? name;
  const tenant = draft.tenant ?? storedTenant;
  const email = draft.email ?? storedEmail;
  const secret = draft.secret ?? '';
  const storedSentry = {
    organization: configString(account, 'organization'),
    sentryProject: configString(account, 'sentryProject'),
    project: configString(account, 'project'),
  };
  const sentry = {
    organization: draft.organization ?? storedSentry.organization,
    sentryProject: draft.sentryProject ?? storedSentry.sentryProject,
    project: draft.project ?? storedSentry.project,
  };
  const changedTarget = Boolean(
    (host && (tenant.trim().toLowerCase() !== storedTenant || email.trim() !== storedEmail)) ||
    (type === 'sentry' &&
      (sentry.organization !== storedSentry.organization ||
        sentry.sentryProject !== storedSentry.sentryProject ||
        sentry.project !== storedSentry.project)),
  );
  const wantsUpdate = Boolean(
    account && (secret || changedTarget || label.trim() !== account.name),
  );
  const requiresSecret = !account || changedTarget || !account.secret_hint;
  const mutationKey = ['live-connector', type];
  const pending = useIsMutating({ mutationKey }) > 0;
  const canSubmit = Boolean(
    label.trim() && (requiresSecret || secret ? secret.trim().length >= 8 : true),
  );

  function remember(connection: PublicConnection) {
    client.setQueryData<Accounts>(connectionsKey, (old) => {
      const current = old?.connections ?? [];
      return {
        connections: current.some(({ id }) => id === connection.id)
          ? current.map((entry) => (entry.id === connection.id ? connection : entry))
          : [...current, connection],
      };
    });
    setSelectedId(connection.id);
  }
  const save = useMutation({
    mutationKey,
    mutationFn: async () => {
      const config =
        type === 'sentry' ? sentry : host ? { tenant, ...(type === 'jira' ? { email } : {}) } : {};
      let current = account;
      if (!current || wantsUpdate) {
        const { connection } = await api<Saved>(
          current ? `/connections/${current.id}` : '/connections',
          {
            method: current ? 'PATCH' : 'POST',
            body: current
              ? {
                  name: label.trim(),
                  ...(changedTarget ? { config } : {}),
                  ...(secret ? { secret } : {}),
                }
              : { type, name: label.trim(), config, secret },
          },
        );
        remember(connection);
        current = connection;
        setDraft({});
      }
      const { connection } = await api<Saved>(`/connections/${current.id}/check`, {
        method: 'POST',
      });
      remember(connection);
      setDraft({});
    },
    onSettled: invalidate,
  });
  const remove = useMutation({
    mutationKey,
    mutationFn: (id: string) => api(`/connections/${id}`, { method: 'DELETE' }),
    onSuccess: (_, id) => {
      client.setQueryData<Accounts>(
        connectionsKey,
        (old) =>
          old && {
            connections: old.connections.filter((connection) => connection.id !== id),
          },
      );
      setSelectedId(undefined);
      setDraft({});
      save.reset();
    },
    onSettled: invalidate,
  });
  function edit(key: keyof Draft, value: string) {
    if (save.isError) save.reset();
    if (remove.isError || remove.isSuccess) remove.reset();
    setDraft((current) => ({ ...current, [key]: value }));
  }
  const failure = save.error ?? remove.error;
  return (
    <Dialog workspace title={name} titleIcon={icon} onClose={close}>
      <p>{t(`workspace:${type}`)}</p>
      <p>{t(`requirements.${type}`)}</p>
      <div className="live-connector">
        <form
          className="live-connector__form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!pending && canSubmit) save.mutate();
          }}
        >
          <fieldset disabled={pending} className="live-connector__fields">
            {accounts.length > 1 && (
              <Select
                label={t('savedAccount')}
                value={account?.id ?? ''}
                onChange={(event) => {
                  setSelectedId(event.target.value);
                  setDraft({});
                  save.reset();
                  remove.reset();
                }}
              >
                {accounts.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.name}
                  </option>
                ))}
              </Select>
            )}
            <Field
              label={t('connections:access.accountLabel')}
              autoComplete="off"
              required
              maxLength={100}
              value={label}
              onChange={(event) => edit('name', event.target.value)}
            />
            {host && (
              <Field
                label={t('workspace:tenant')}
                hint={'…' + host}
                required
                maxLength={63}
                pattern={tenantPattern}
                value={tenant}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                data-autofocus={!account && !tenant ? '' : undefined}
                onChange={(event) => edit('tenant', event.target.value)}
              />
            )}
            {type === 'jira' && (
              <Field
                label={t('connections:access.email')}
                type="email"
                required
                maxLength={254}
                value={email}
                autoComplete="off"
                onChange={(event) => edit('email', event.target.value)}
              />
            )}
            {type === 'sentry' && <SentryTargetFields target={sentry} change={edit} />}
            <Field
              label={t(`secrets.${type}`)}
              type="password"
              autoComplete="new-password"
              required={requiresSecret}
              hint={
                account ? t(requiresSecret ? 'newSecretRequired' : 'optionalSecret') : undefined
              }
              minLength={8}
              maxLength={4096}
              value={secret}
              data-autofocus={!account && !host ? '' : undefined}
              onChange={(event) => edit('secret', event.target.value)}
            />
          </fieldset>
          {account && (
            <>
              <ConnectionAccess type={type} />
              {account.last_checked_at && (
                <p>
                  {t('connections:access.checked', {
                    time: formatDateTime(account.last_checked_at),
                  })}
                </p>
              )}
              {!pending && <CheckStatus account={account} />}
            </>
          )}
          {failure && (
            <p role="alert" className="live-connector__error">
              {errorText(t, failure)}
            </p>
          )}
          {remove.isSuccess && <p role="status">{t('removed')}</p>}
          <button className="btn primary submit" disabled={pending || !canSubmit} type="submit">
            {save.isPending
              ? t('connections:actions.checking')
              : !account
                ? t('workspace:connect')
                : wantsUpdate
                  ? t('saveAndCheck')
                  : t('workspace:recheck')}
          </button>
        </form>
        {account && (
          <div className="live-connector__actions">
            {account.status === 'ok' && <ProviderActionsLink type={type} close={close} />}
            <button
              type="button"
              className="quiet"
              disabled={pending}
              onClick={async () => {
                if (await ask(t('connections:actions.confirmDelete', { name: account.name })))
                  remove.mutate(account.id);
              }}
            >
              {t('workspace:disconnect')}
            </button>
          </div>
        )}
      </div>
    </Dialog>
  );
}
