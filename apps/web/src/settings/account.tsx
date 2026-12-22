import { FlowReviews } from '../components/FlowReviews.tsx';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';
import { meQuery } from '../lib/auth.ts';
import { api, errorText } from '../lib/api.ts';
import { Button } from '../components/Button.tsx';
import { formatDateTime } from '../i18n/format.ts';

type Session = { id: string; current: boolean; expires_at: string };
function Account() {
  const { t } = useTranslation('settings');
  const me = useQuery(meQuery);
  const sessions = useQuery({
    queryKey: ['auth', 'sessions'],
    queryFn: () => api<{ sessions: Session[] }>('/auth/sessions'),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api('/auth/sessions/' + id, { method: 'DELETE' }),
    onSuccess: () => sessions.refetch(),
  });
  const failure = sessions.error ?? revoke.error;
  if (!me.data) return null;
  return (
    <>
      <p>{t('account.signedInAs', { name: me.data.name, email: me.data.email })}</p>
      {me.data.role === 'member' && <FlowReviews />}
      <h3 className="font-medium">{t('team.sessions')}</h3>
      {failure && <p role="alert">{errorText(t, failure)}</p>}
      {sessions.data?.sessions.map((s) => (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm" key={s.id}>
          <span>{t('team.until', { date: formatDateTime(s.expires_at) })}</span>
          {s.current ? (
            <span className="text-muted">{t('team.current')}</span>
          ) : (
            <Button
              variant="secondary"
              disabled={revoke.isPending}
              onClick={() => revoke.mutate(s.id)}
            >
              {t('team.revoke')}
            </Button>
          )}
        </div>
      ))}
    </>
  );
}
export default defineSection({ titleKey: 'settings:account.title', order: 10, component: Account });
