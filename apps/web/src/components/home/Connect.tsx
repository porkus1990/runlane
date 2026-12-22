import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { PublicConnection } from '@werkbank/shared';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Dialog } from '../Dialog.tsx';
import { Field } from '../Field.tsx';
import {
  ConnectionAccess,
  ConnectionAccount,
  useInvalidateConnections,
} from '../connections/ConnectionAccount.tsx';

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
    <Dialog workspace title={name} onClose={close}>
      <p>{t('verifyOnly')}</p>
      {accounts.length > 0 ? (
        <ul className="space-y-2">
          {accounts.map((connection) => (
            <ConnectionAccount key={connection.id} connection={connection} checkable />
          ))}
        </ul>
      ) : (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!save.isPending && label.trim()) save.mutate();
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
          <Button
            className="self-start"
            disabled={save.isPending || !label.trim() || secret.trim().length < 8}
            type="submit"
          >
            {t(save.isPending ? 'connections:actions.checking' : 'connect')}
          </Button>
        </form>
      )}
      {save.error && <p role="alert">{errorText(t, save.error)}</p>}
    </Dialog>
  );
}
