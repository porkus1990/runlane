import { useConfirm } from '../components/Confirmation.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { PublicConnection } from '@werkbank/shared';
import { defineSection } from '../app/section.ts';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { ConnectionDetails } from '../components/connections/ConnectionAccount.tsx';
import { api, errorText } from '../lib/api.ts';

const queryKey = ['connections'];
const STEPS = ['project', 'api', 'consent', 'client', 'publish', 'connect'] as const;
const OUTCOMES = ['ok', 'denied', 'expired', 'failed', 'missing_scopes'];

interface Setup {
  redirect_uri: string;
  scopes: string[];
}

function Account({ connection, setup }: { connection: PublicConnection; setup: Setup }) {
  const { t } = useTranslation('google');
  const ask = useConfirm();
  const client = useQueryClient();
  const invalidate = () => client.invalidateQueries({ queryKey });
  const [drive, setDrive] = useState(
    connection.scopes.includes('https://www.googleapis.com/auth/drive.readonly'),
  );
  const connect = useMutation({
    mutationFn: () =>
      api<{ url: string }>(`/connections/${connection.id}/google/authorize`, {
        method: 'POST',
        body: { drive },
      }),
    onSuccess: ({ url }) => window.location.assign(url),
  });
  const check = useMutation({
    mutationFn: () => api(`/connections/${connection.id}/check`, { method: 'POST' }),
    onSettled: invalidate,
  });
  const remove = useMutation({
    mutationFn: () => api(`/connections/${connection.id}`, { method: 'DELETE' }),
    onSuccess: invalidate,
  });
  const busy = check.isPending || remove.isPending || connect.isPending;
  const connected = connection.scopes.length > 0;
  const missing = (
    drive ? ['https://www.googleapis.com/auth/drive.readonly'] : setup.scopes
  ).filter((scope) => !connection.scopes.includes(scope));
  const error = connect.error ?? check.error ?? remove.error;

  return (
    <li
      aria-label={connection.name}
      className="flex flex-col gap-2 rounded-control border border-border p-3"
    >
      <div className="flex flex-wrap items-baseline gap-x-3">
        <span className="font-medium">{connection.name}</span>
        <span className="ml-auto text-sm">
          {t(connection.status === 'error' ? 'state.error' : connected ? 'state.ok' : 'state.open')}
        </span>
      </div>
      <ConnectionDetails connection={connection} />
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="size-5 shrink-0"
          checked={drive}
          onChange={(e) => setDrive(e.target.checked)}
        />
        {t('flows:driveScope')}
      </label>
      {connected && missing.length > 0 && <p className="text-sm">{t('state.missing')}</p>}
      {error && <p role="alert">{errorText(t, error)}</p>}
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy} onClick={() => connect.mutate()}>
          {t(connected ? 'actions.reconnect' : 'actions.connect')}
        </Button>
        {connected && (
          <Button variant="secondary" disabled={busy} onClick={() => check.mutate()}>
            {t('actions.check')}
          </Button>
        )}
        <Button
          variant="ghost"
          disabled={busy}
          onClick={async () => {
            if (await ask(t('connections:actions.confirmDelete', { name: connection.name })))
              remove.mutate();
          }}
        >
          {t('connections:actions.delete')}
        </Button>
      </div>
    </li>
  );
}

export function AddGoogleClient({ workspace = false }: { workspace?: boolean }) {
  const { t } = useTranslation('google');
  const client = useQueryClient();
  const [name, setName] = useState('Google');
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const create = useMutation({
    mutationFn: () =>
      api('/connections', {
        method: 'POST',
        body: { type: 'google', name, secret, config: { client_id: clientId } },
      }),
    onSuccess: () => {
      setClientId('');
      setSecret('');
      return client.invalidateQueries({ queryKey });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!create.isPending) create.mutate();
  };

  return (
    <form
      className={workspace ? 'connector-form' : 'flex flex-col gap-3 border-t border-border pt-3'}
      onSubmit={submit}
    >
      <Field
        label={t('form.name')}
        required
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label={t('form.clientId')}
        required
        autoComplete="off"
        value={clientId}
        onChange={(e) => setClientId(e.target.value)}
      />
      <Field
        label={t('form.clientSecret')}
        type="password"
        autoComplete="off"
        required
        minLength={8}
        value={secret}
        onChange={(e) => setSecret(e.target.value)}
      />
      {create.error && <p role="alert">{errorText(t, create.error)}</p>}
      {workspace ? (
        <button
          type="submit"
          className="btn primary submit"
          disabled={
            create.isPending || !name.trim() || !clientId.trim() || secret.trim().length < 8
          }
        >
          {t('form.add')}
        </button>
      ) : (
        <Button type="submit" className="self-start" disabled={create.isPending}>
          {t('form.add')}
        </Button>
      )}
    </form>
  );
}

function Google() {
  const { t } = useTranslation('google');
  const [outcome] = useState(() => new URLSearchParams(window.location.search).get('google'));
  const [copied, setCopied] = useState(false);
  const setup = useQuery({ queryKey: ['google'], queryFn: () => api<Setup>('/google') });
  const list = useQuery({
    queryKey,
    queryFn: () => api<{ connections: PublicConnection[] }>('/connections'),
  });
  const accounts = list.data?.connections.filter((c) => c.type === 'google') ?? [];
  const redirectUri = setup.data?.redirect_uri ?? '';

  return (
    <>
      <p className="text-sm text-muted">{t('intro')}</p>
      {outcome && OUTCOMES.includes(outcome) && <p role="status">{t(`outcome.${outcome}`)}</p>}
      {setup.error && <p role="alert">{errorText(t, setup.error)}</p>}
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1">
          <Field
            label={t('redirect.label')}
            hint={t('redirect.hint')}
            readOnly
            value={redirectUri}
            onFocus={(e) => e.target.select()}
          />
        </div>
        <Button
          variant="secondary"
          onClick={() => {
            void navigator.clipboard?.writeText(redirectUri).then(() => setCopied(true));
          }}
        >
          {t(copied ? 'redirect.copied' : 'redirect.copy')}
        </Button>
      </div>
      <details className="text-sm">
        <summary className="min-h-11 cursor-pointer font-medium">{t('help.title')}</summary>
        <ol className="list-decimal pl-5">
          {STEPS.map((step) => (
            <li key={step}>{t(`help.${step}`)}</li>
          ))}
        </ol>
      </details>
      {setup.data && (
        <div className="text-sm">
          <p>{t(setup.data.scopes.length ? 'scopes.title' : 'scopes.none')}</p>
          <ul className="list-disc pl-5">
            {setup.data.scopes.map((scope) => (
              <li key={scope} className="break-all">
                <code>{scope}</code>
              </li>
            ))}
          </ul>
        </div>
      )}
      {setup.data && (
        <ul className="flex flex-col gap-2">
          {accounts.map((connection) => (
            <Account key={connection.id} connection={connection} setup={setup.data} />
          ))}
        </ul>
      )}
      <AddGoogleClient />
    </>
  );
}

export default defineSection({
  ownerOnly: true,
  titleKey: 'google:title',
  order: 25,
  component: Google,
});
