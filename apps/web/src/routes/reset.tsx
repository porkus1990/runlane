import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { defineRoute } from '../app/route.ts';
import { AuthScreen } from '../components/AuthScreen.tsx';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { api, errorText } from '../lib/api.ts';

function Reset() {
  const { t } = useTranslation('auth');
  // The one-time token arrives in the URL fragment, so it never reaches a server log.
  const [token] = useState(() => new URLSearchParams(location.hash.slice(1)).get('token'));
  const [mismatch, setMismatch] = useState(false);
  const reset = useMutation({
    mutationFn: (body: { token: string; new_password: string }) =>
      api('/auth/reset', { method: 'POST', body }),
    // Drop the token from the address bar and history once it is used.
    onSuccess: () => history.replaceState(null, '', '/reset'),
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const next = String(data.get('new_password') ?? '');
    if (!token) return;
    if (next !== String(data.get('confirm_password') ?? '')) {
      setMismatch(true);
      return;
    }
    setMismatch(false);
    reset.mutate({ token, new_password: next });
  };
  const problem = mismatch ? t('password.mismatch') : reset.error ? errorText(t, reset.error) : '';
  const invalid = problem ? { 'aria-invalid': true } : {};
  return (
    <AuthScreen title={t('reset.title')}>
      {reset.isSuccess ? (
        <>
          <p role="status">{t('reset.done')}</p>
          <a
            href="/login"
            className="rounded-control border border-border p-3 text-center font-medium hover:bg-surface-2"
          >
            {t('reset.toLogin')}
          </a>
        </>
      ) : token ? (
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <p className="text-muted">{t('reset.intro')}</p>
          <p id="reset-rules" className="text-sm text-muted">
            {t('password.rules')}
          </p>
          <Field
            label={t('password.new')}
            name="new_password"
            type="password"
            autoComplete="new-password"
            maxLength={256}
            required
            aria-describedby={problem ? 'reset-rules reset-error' : 'reset-rules'}
            {...invalid}
          />
          <Field
            label={t('password.confirm')}
            name="confirm_password"
            type="password"
            autoComplete="new-password"
            maxLength={256}
            required
            aria-describedby={problem ? 'reset-error' : undefined}
            {...invalid}
          />
          {problem && (
            <p id="reset-error" role="alert" className="text-danger">
              {problem}
            </p>
          )}
          <Button type="submit" disabled={reset.isPending}>
            {t('reset.submit')}
          </Button>
        </form>
      ) : (
        <p>{t('reset.missingToken')}</p>
      )}
    </AuthScreen>
  );
}

export default defineRoute({ path: '/reset', component: Reset, public: true });
