import { useState, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import type { PublicConnection } from '@werkbank/shared';
import { api, errorText } from '../../lib/api.ts';
import { Dialog } from '../Dialog.tsx';
import { Field } from '../Field.tsx';
import {
  ConnectionAccess,
  ConnectionAccount,
  useInvalidateConnections,
} from '../connections/ConnectionAccount.tsx';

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

export function Connect({
  type,
  name,
  icon,
  accounts,
  close,
}: {
  type: string;
  name: string;
  icon: ReactNode;
  accounts: PublicConnection[];
  close: () => void;
}) {
  const { t } = useTranslation('workspace');
  const invalidate = useInvalidateConnections();
  const [secret, setSecret] = useState('');
  const [tenant, setTenant] = useState('');
  const [email, setEmail] = useState('');
  const [label, setLabel] = useState(name);
  const save = useMutation({
    mutationFn: async () => {
      const { connection } = await api<{ connection: PublicConnection }>('/connections', {
        method: 'POST',
        body: { type, name: label.trim(), config: { tenant, email }, secret },
      });
      setSecret('');
      await api(`/connections/${connection.id}/check`, { method: 'POST' });
    },
    onSettled: invalidate,
  });
  return (
    <Dialog workspace title={name} titleIcon={icon} onClose={close}>
      <p>{t(type)}</p>
      {accounts.length > 0 ? (
        <ul className="space-y-2">
          {accounts.map((connection) => (
            <ConnectionAccount key={connection.id} connection={connection} checkable />
          ))}
        </ul>
      ) : (
        <form
          className="connector-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!save.isPending && label.trim() && secret.trim().length >= 8) save.mutate();
          }}
        >
          <ConnectionAccess type={type} />
          <Field
            label={t('connections:access.accountLabel')}
            required
            maxLength={100}
            value={label}
            onChange={(event) => setLabel(event.target.value)}
          />
          {(type === 'jira' || type === 'n8n') && (
            <Field
              label={t('tenant')}
              hint={type === 'jira' ? '….atlassian.net' : '….app.n8n.cloud'}
              required
              maxLength={63}
              pattern="[a-zA-Z0-9\-]+"
              value={tenant}
              onChange={(event) => setTenant(event.target.value)}
            />
          )}
          {type === 'jira' && (
            <Field
              label={t('connections:access.email')}
              type="email"
              required
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          )}
          <Field
            label={t(type === 'googledrive' ? 'driveToken' : 'token')}
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            maxLength={4096}
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
          />
          <button
            className="btn primary"
            disabled={save.isPending || !label.trim() || secret.trim().length < 8}
            type="submit"
          >
            {t(save.isPending ? 'connections:actions.checking' : 'connect')}
          </button>
        </form>
      )}
      {save.error && <p role="alert">{errorText(t, save.error)}</p>}
      <ProviderActionsLink type={type} close={close} />
    </Dialog>
  );
}
