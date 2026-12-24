import { useMutation, useQuery } from '@tanstack/react-query';
import { Navigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { defineRoute } from '../app/route.ts';
import { PasswordChangeForm } from '../components/account/PasswordChangeForm.tsx';
import { AuthScreen } from '../components/AuthScreen.tsx';
import { Button } from '../components/Button.tsx';
import { api } from '../lib/api.ts';
import { meQuery } from '../lib/auth.ts';
import { clearDrafts } from '../lib/draft-store.ts';

/** Shown outside the app layout, because the server blocks everything else until this is done. */
function PasswordChange() {
  const { t } = useTranslation('auth');
  const me = useQuery({ ...meQuery, staleTime: 0, retry: false });
  const logout = useMutation({
    mutationFn: () => api('/auth/logout', { method: 'POST' }),
    onSuccess: () => {
      clearDrafts();
      location.assign('/login');
    },
  });
  if (me.isError) return <Navigate to="/login" />;
  if (!me.data) return null;
  if (!me.data.must_change_password) return <Navigate to="/" />;
  return (
    <AuthScreen title={t('password.changeTitle')}>
      <p className="text-muted">{t('password.changeIntro')}</p>
      <PasswordChangeForm onDone={() => location.assign('/')} />
      <Button variant="ghost" onClick={() => logout.mutate()}>
        {t('password.logout')}
      </Button>
    </AuthScreen>
  );
}

export default defineRoute({ path: '/password-change', component: PasswordChange, public: true });
