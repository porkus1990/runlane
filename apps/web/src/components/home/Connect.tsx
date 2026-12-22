import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { PublicConnection } from '@werkbank/shared';
import { api, errorText } from '../../lib/api.ts';
import { formatDateTime } from '../../i18n/format.ts';
import { Dialog } from '../Dialog.tsx';

export function Connect({
  type,
  name,
  accounts,
  close,
}: {
  type: string;
  name: string;
  accounts: PublicConnection[];
  close: () => void;
}) {
  const { t } = useTranslation('workspace');
  const cache = useQueryClient();
  const [secret, setSecret] = useState('');
  const [tenant, setTenant] = useState('');
  const [email, setEmail] = useState('');
  const [failed, setFailed] = useState(false);
  const save = useMutation({
    mutationFn: async ({ id, remove }: { id?: string; remove?: boolean }) => {
      setFailed(false);
      if (remove && id) {
        await api('/connections/' + id, { method: 'DELETE' });
        return;
      }
      const key =
        id ??
        (
          await api<{ connection: PublicConnection }>('/connections', {
            method: 'POST',
            body: { type, name, config: { tenant, email }, secret },
          })
        ).connection.id;
      setSecret('');
      const { connection } = await api<{ connection: PublicConnection }>(
        '/connections/' + key + '/check',
        { method: 'POST' },
      );
      if (connection.status !== 'ok') setFailed(true);
      else close();
    },
    onSettled: () => cache.invalidateQueries({ queryKey: ['connections'] }),
  });
  return (
    <Dialog workspace title={name} onClose={close}>
      <p>{t('verifyOnly')}</p>
      <p>{t('scopeCheck', { target: t('access_' + type) })}</p>
      {accounts.map((c) => (
        <div key={c.id}>
          <hr />
          <strong>
            {c.name} ·{' '}
            {t(c.status === 'ok' ? 'connected' : c.status === 'error' ? 'error' : 'unchecked')}
          </strong>
          {c.last_checked_at && (
            <p>{t('lastChecked', { date: formatDateTime(c.last_checked_at) })}</p>
          )}
          <button
            className="btn"
            disabled={save.isPending}
            onClick={() => save.mutate({ id: c.id })}
          >
            {t('recheck')}
          </button>
          <button
            className="btn"
            disabled={save.isPending}
            onClick={() => {
              if (confirm(t('disconnectConfirm', { name })))
                save.mutate({ id: c.id, remove: true });
            }}
          >
            {t('disconnect')}
          </button>
        </div>
      ))}
      {!accounts.length && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate({});
          }}
        >
          {(type === 'jira' || type === 'n8n') && (
            <label>
              {t('tenant')} · {type === 'jira' ? '… .atlassian.net' : '… .app.n8n.cloud'}
              <input
                required
                maxLength={63}
                pattern="[a-zA-Z0-9\-]+"
                value={tenant}
                onChange={(e) => setTenant(e.target.value)}
              />
            </label>
          )}
          {type === 'jira' && (
            <label>
              E-Mail
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
          )}
          <label>
            {t(type === 'googledrive' ? 'driveToken' : 'token')}
            <input
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              maxLength={4096}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
          </label>
          <button
            disabled={save.isPending || secret.trim().length < 8}
            className="btn primary"
            type="submit"
          >
            {t('connect')}
          </button>
        </form>
      )}
      {save.error && <p role="alert">{errorText(t, save.error)}</p>}
      {failed && <p role="alert">{t('error')}</p>}
    </Dialog>
  );
}
