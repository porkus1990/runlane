import { useMutation, useQuery } from '@tanstack/react-query';
import { Navigate } from '@tanstack/react-router';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AuthScreen } from '../components/AuthScreen.tsx';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { Glyph } from '../components/Glyph.tsx';
import { api, errorText } from '../lib/api.ts';
import { statusQuery } from '../lib/auth.ts';
import { takeTarget } from '../lib/return-to.ts';

function Login() {
  const { t } = useTranslation('auth');
  const status = useQuery(statusQuery);
  // Somebody who is signed in has nothing to do here. Own query: a 401 is the normal case and
  // must not reset the cache like an expired session does.
  const session = useQuery({
    queryKey: ['auth', 'signed-in'],
    queryFn: () =>
      api('/auth/me').then(
        () => true,
        () => false,
      ),
    staleTime: 0,
    gcTime: 0,
  });
  const login = useMutation({
    mutationFn: (body: Record<string, unknown>) => api('/auth/login', { method: 'POST', body }),
    onSuccess: () => location.assign(takeTarget()),
  });

  if (status.data?.setup_required) return <Navigate to="/setup" hash={location.hash.slice(1)} />;

  if (session.data && !login.isPending && !login.isSuccess) return <Navigate to="/" replace />;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    login.mutate(Object.fromEntries(new FormData(event.currentTarget)));
  };

  return (
    <AuthScreen title={t('login.title')}>
      {status.data?.oidc && (
        <a href="/api/auth/oidc/start" className="auth-sso">
          <Glyph name="KeyRound" size={16} />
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
            <Glyph name="ArrowRight" size={16} />
          </Button>
        </form>
      )}
    </AuthScreen>
  );
}

export default Login;
