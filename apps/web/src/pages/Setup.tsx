import { useMutation, useQuery } from '@tanstack/react-query';
import { Navigate } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AuthScreen } from '../components/AuthScreen.tsx';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { Glyph } from '../components/Glyph.tsx';
import { api, errorText } from '../lib/api.ts';
import { statusQuery } from '../lib/auth.ts';

function Setup() {
  const { t } = useTranslation('auth');
  const status = useQuery(statusQuery);
  // The one-time token arrives in the URL fragment of the link from the server log.
  const [token] = useState(() => new URLSearchParams(location.hash.slice(1)).get('token'));
  const setup = useMutation({
    mutationFn: (body: Record<string, unknown>) => api('/auth/setup', { method: 'POST', body }),
    onSuccess: () => location.assign('/welcome'),
  });

  if (status.data && !status.data.setup_required) return <Navigate to="/login" />;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setup.mutate({ ...Object.fromEntries(new FormData(event.currentTarget)), token });
  };

  return (
    <AuthScreen title={t('setup.title')}>
      {token ? (
        <form onSubmit={submit} className="flex flex-col gap-4">
          <p className="text-muted">{t('setup.intro')}</p>
          <Field label={t('field.name')} name="name" autoComplete="name" required />
          <Field
            label={t('field.email')}
            name="email"
            type="email"
            autoComplete="username"
            required
          />
          <Field
            label={t('field.password')}
            hint={t('field.passwordHint')}
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={256}
            required
          />
          {setup.error && (
            <p role="alert" className="text-danger">
              {errorText(t, setup.error)}
            </p>
          )}
          <Button type="submit" disabled={setup.isPending}>
            {t('setup.submit')}
            <Glyph name="ArrowRight" size={16} />
          </Button>
        </form>
      ) : (
        <p className="auth-notice">
          <Glyph name="KeyRound" />
          {t('setup.missingToken')}
        </p>
      )}
    </AuthScreen>
  );
}

export default Setup;
