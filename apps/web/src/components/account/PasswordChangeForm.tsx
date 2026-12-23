import { useMutation } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../Button.tsx';
import { Field } from '../Field.tsx';
import { api, errorText } from '../../lib/api.ts';

/** Change of the own password. Used in the account settings and on the forced-change page. */
export function PasswordChangeForm({ onDone }: { onDone?: () => void }) {
  const { t } = useTranslation('auth');
  const [mismatch, setMismatch] = useState(false);
  const change = useMutation({
    mutationFn: (body: { current_password: string; new_password: string }) =>
      api('/auth/password', { method: 'POST', body }),
    onSuccess: () => onDone?.(),
  });
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const next = String(data.get('new_password') ?? '');
    if (next !== String(data.get('confirm_password') ?? '')) {
      setMismatch(true);
      return;
    }
    setMismatch(false);
    change.mutate(
      { current_password: String(data.get('current_password') ?? ''), new_password: next },
      { onSuccess: () => form.reset() },
    );
  };
  const problem = mismatch
    ? t('password.mismatch')
    : change.error
      ? errorText(t, change.error)
      : '';
  const invalid = problem ? { 'aria-invalid': true } : {};
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
      <p id="password-rules" className="text-sm text-muted">
        {t('password.rules')}
      </p>
      <Field
        label={t('password.current')}
        name="current_password"
        type="password"
        autoComplete="current-password"
        required
      />
      <Field
        label={t('password.new')}
        name="new_password"
        type="password"
        autoComplete="new-password"
        maxLength={256}
        required
        aria-describedby={problem ? 'password-rules password-error' : 'password-rules'}
        {...invalid}
      />
      <Field
        label={t('password.confirm')}
        name="confirm_password"
        type="password"
        autoComplete="new-password"
        maxLength={256}
        required
        aria-describedby={problem ? 'password-error' : undefined}
        {...invalid}
      />
      {problem && (
        <p id="password-error" role="alert" className="text-danger">
          {problem}
        </p>
      )}
      {change.isSuccess && !problem && (
        <p role="status" className="text-success">
          {t('password.saved')}
        </p>
      )}
      <Button type="submit" disabled={change.isPending}>
        {t('password.submit')}
      </Button>
    </form>
  );
}
