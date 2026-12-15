import { useMutation, useQuery } from '@tanstack/react-query';
import { Navigate } from '@tanstack/react-router';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { defineRoute } from '../app/route.ts';
import { AuthScreen } from '../components/AuthScreen.tsx';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { api, errorText } from '../lib/api.ts';
import { statusQuery } from '../lib/auth.ts';
import { takeTarget } from '../lib/return-to.ts';

function Login() {
  const { t } = useTranslation('auth');
  const status = useQuery(statusQuery);
  const login = useMutation({
    mutationFn: (body: Record<string, unknown>) => api('/auth/login', { method: 'POST', body }),
    onSuccess: () => location.assign(takeTarget()),
  });

  if (status.data?.setup_required) return <Navigate to="/setup" hash={location.hash.slice(1)} />;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    login.mutate(Object.fromEntries(new FormData(event.currentTarget)));
  };

  return (
    <AuthScreen title={t('login.title')}>
      {status.data?.oidc && (
        <a
          href="/api/auth/oidc/start"
          className="mb-3 block rounded-control border border-border p-3 text-center font-medium hover:bg-surface-2"
        >
          {t('login.sso')}
        </a>
      )}
      {!status.data?.required && (
        <form onSubmit={submit} className="flex flex-col gap-4">
          <Field
            label={t('field.email')}
            name="email"
            type="email"
            autoComplete="username"
            required
          />
          <Field
            label={t('field.password')}
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
          {login.error && (
            <p role="alert" className="text-danger">
              {errorText(t, login.error)}
            </p>
          )}
          <Button type="submit" disabled={login.isPending}>
            {t('login.submit')}
          </Button>
        </form>
      )}
    </AuthScreen>
  );
}

export default defineRoute({ path: '/login', component: Login, public: true });
