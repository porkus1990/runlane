import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  GRAPH_CAPABILITIES,
  GRAPH_SERVICES,
  type GraphCapability,
  type GraphService,
  type PublicConnection,
} from '@werkbank/shared';
import { Button } from '../components/Button.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { Field } from '../components/Field.tsx';
import { api, errorText } from '../lib/api.ts';

const path = '/graph/connections';
const key = ['graph-connections'] as const;
const outcomes = ['ok', 'scope', 'identity', 'expired', 'rate_limited', 'denied', 'failed'];

interface GraphList {
  enabled: boolean;
  redirect_uri: string;
  capabilities: Record<GraphService, Partial<Record<GraphCapability, string>>>;
  connections: PublicConnection[];
}

export default function GraphConnections({ service }: { service?: GraphService } = {}) {
  const { t } = useTranslation('graph');
  const client = useQueryClient();
  const accounts = useQuery({ queryKey: key, queryFn: () => api<GraphList>(path) });
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<PublicConnection>();
  const [notice, setNotice] = useState(
    () => new URLSearchParams(location.search).get('graph') ?? '',
  );
  const invalidate = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: key }),
      client.invalidateQueries({ queryKey: ['connections'] }),
    ]);
  };
  const action = useMutation({
    mutationFn: async ({ id, capability }: { id: string; capability?: GraphCapability }) => {
      if (!capability) return api(`${path}/${id}/revoke`, { method: 'POST', body: {} });
      const { url } = await api<{ url: string }>(`${path}/${id}/authorize`, {
        method: 'POST',
        body: { capability },
      });
      location.assign(url);
    },
    onSuccess: async (_result, { capability }) => {
      if (capability) return;
      setRevoking(undefined);
      setNotice('revoked');
      await invalidate();
    },
  });
  if (accounts.isPending) return <p role="status">{t('common:loading')}</p>;
  if (accounts.isError)
    return (
      <>
        <p role="alert">{errorText(t, accounts.error)}</p>
        <Button onClick={() => void accounts.refetch()}>{t('retry')}</Button>
      </>
    );
  const { enabled, connections, redirect_uri, capabilities } = accounts.data;
  const visible = connections.filter((row) => !service || row.config['service'] === service);

  return (
    <div className="space-y-4">
      {!enabled && <p role="status">{t('disabled')}</p>}
      {enabled && <Field label={t('redirect')} readOnly value={redirect_uri} />}
      {(outcomes.includes(notice) || notice === 'revoked') && (
        <p role={notice === 'ok' || notice === 'revoked' ? 'status' : 'alert'}>
          {t('outcome.' + notice)}
        </p>
      )}
      {action.error && !revoking && <p role="alert">{errorText(t, action.error)}</p>}
      {visible.length === 0 && <p>{t('empty')}</p>}
      {visible.map((row) => {
        const area = String(row.config['service']) as GraphService;
        return (
          <article className="space-y-2 rounded-control border border-border p-3" key={row.id}>
            <h3 className="font-semibold">
              {row.name} · {t('service.' + area)}
            </h3>
            <p className="break-all text-sm">
              {t('identity', { user: row.config['user_id'], tenant: row.config['tenant_id'] })}
            </p>
            <p role="status">{t('status.' + row.status)}</p>
            <ul className="space-y-2">
              {GRAPH_CAPABILITIES.map((capability) => {
                const scope = capabilities[area]?.[capability];
                if (!scope) return null;
                const granted = row.status === 'ok' && row.scopes.includes(scope);
                return (
                  <li className="flex flex-wrap items-center gap-2" key={capability}>
                    <span>
                      {t('capability.' + capability)} ({scope}) ·{' '}
                      {t(granted ? 'granted' : 'missing')}
                    </span>
                    {enabled && (
                      <Button
                        disabled={action.isPending}
                        onClick={() => {
                          setNotice('');
                          action.mutate({ id: row.id, capability });
                        }}
                      >
                        {t(granted ? 'renew' : 'grant', {
                          capability: t('capability.' + capability),
                        })}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
            <Button
              disabled={action.isPending}
              onClick={() => {
                action.reset();
                setRevoking(row);
              }}
            >
              {t('revoke')}
            </Button>
          </article>
        );
      })}
      {enabled && <Button onClick={() => setCreating(true)}>{t('add')}</Button>}
      {creating && (
        <GraphForm
          service={service}
          onClose={() => setCreating(false)}
          onSaved={async () => {
            setCreating(false);
            await invalidate();
          }}
        />
      )}
      {revoking && (
        <Dialog title={t('revoke')} onClose={() => setRevoking(undefined)}>
          <p>{t('confirmRevoke', { name: revoking.name })}</p>
          {action.error && <p role="alert">{errorText(t, action.error)}</p>}
          <Button disabled={action.isPending} onClick={() => action.mutate({ id: revoking.id })}>
            {t('revoke')}
          </Button>
        </Dialog>
      )}
    </div>
  );
}

function GraphForm({
  service,
  onClose,
  onSaved,
}: {
  service: GraphService | undefined;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const { t } = useTranslation('graph');
  const [area, setArea] = useState<GraphService>(service ?? 'mail');
  const save = useMutation({
    mutationFn: async (form: FormData) => {
      await api(path, {
        method: 'POST',
        body: {
          name: form.get('name'),
          client_secret: form.get('client_secret'),
          target: {
            service: area,
            tenant_id: form.get('tenant_id'),
            client_id: form.get('client_id'),
            user_id: form.get('user_id'),
            ...(area === 'sharepoint'
              ? { site_id: form.get('site_id'), drive_id: form.get('drive_id') }
              : {}),
          },
        },
      });
    },
    onSuccess: onSaved,
    onSettled: (_result, _error, form) => {
      form.delete('client_secret');
    },
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!save.isPending) save.mutate(new FormData(event.currentTarget));
  };
  return (
    <Dialog title={t('add')} onClose={onClose}>
      <form className="flex flex-col gap-3" onSubmit={submit}>
        <Field label={t('name')} name="name" required maxLength={100} data-autofocus />
        {!service && (
          <label className="flex flex-col gap-1">
            {t('serviceLabel')}
            <select
              className="rounded-control border border-border bg-surface p-2"
              value={area}
              onChange={(event) => setArea(event.target.value as GraphService)}
            >
              {GRAPH_SERVICES.map((option) => (
                <option key={option} value={option}>
                  {t('service.' + option)}
                </option>
              ))}
            </select>
          </label>
        )}
        <Field label={t('tenant')} name="tenant_id" required maxLength={36} />
        <Field label={t('client')} name="client_id" required maxLength={36} />
        <Field label={t('user')} name="user_id" required maxLength={36} />
        {area === 'sharepoint' && (
          <>
            <Field label={t('site')} name="site_id" required maxLength={350} />
            <Field
              label={t('drive')}
              name="drive_id"
              required
              pattern="[A-Za-z0-9_!\-]{1,150}"
              maxLength={150}
            />
          </>
        )}
        <Field
          label={t('secret')}
          name="client_secret"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          maxLength={4096}
        />
        {save.error && <p role="alert">{errorText(t, save.error)}</p>}
        <Button type="submit" disabled={save.isPending}>
          {t('save')}
        </Button>
      </form>
    </Dialog>
  );
}
