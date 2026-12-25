import { Glyph, initials } from '../components/Glyph.tsx';
import { FlowReviews } from '../components/FlowReviews.tsx';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';
import { meQuery } from '../lib/auth.ts';
import { api, errorText } from '../lib/api.ts';
import { PasswordChangeForm } from '../components/account/PasswordChangeForm.tsx';
import { MyNotifications } from '../components/account/MyNotifications.tsx';
import { Button } from '../components/Button.tsx';
import { formatDateTime } from '../i18n/format.ts';

type Session = {
  id: string;
  current: boolean;
  expires_at: string;
  last_used_at: string;
  device: string | null;
  ip_prefix: string | null;
};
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
  const revokeOthers = useMutation({
    mutationFn: () => api('/auth/sessions', { method: 'DELETE' }),
    onSuccess: () => sessions.refetch(),
  });
  const failure = sessions.error ?? revoke.error ?? revokeOthers.error;
  if (!me.data) return null;
  return (
    <>
      <div className="settings-person">
        <span className="settings-avatar" aria-hidden="true">
          {initials(me.data.name)}
        </span>
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <strong>{me.data.name}</strong>
            <span className="settings-role">
              {t(me.data.role === 'owner' ? 'account.owner' : 'account.member')}
            </span>
          </div>
          <p className="text-muted">{me.data.email}</p>
        </div>
      </div>
      <div className="settings-sessions">
        <h3 className="settings-title">
          <Glyph name="Monitor" size={19} />
          {t('account.sessionsTitle')}
          {sessions.data && <span className="settings-count">{sessions.data.sessions.length}</span>}
        </h3>
        <p className="text-sm text-muted">{t('account.idleHint')}</p>
        {failure && <p role="alert">{errorText(t, failure)}</p>}
        {sessions.data?.sessions.map((s) => (
          <div className="settings-session" key={s.id}>
            <span className="min-w-0 break-words">
              <strong className="block">{s.device ?? t('account.unknownDevice')}</strong>
              <span className="text-muted">
                {s.ip_prefix ? `${t('account.network', { prefix: s.ip_prefix })} · ` : ''}
                {t('account.lastUsed', { date: formatDateTime(s.last_used_at) })}
                {' · '}
                <time dateTime={s.expires_at}>
                  {t('team.until', { date: formatDateTime(s.expires_at) })}
                </time>
              </span>
            </span>
            {s.current ? (
              <span className="ws-badge mint">{t('team.current')}</span>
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
        {(sessions.data?.sessions.length ?? 0) > 1 && (
          <Button
            variant="secondary"
            disabled={revokeOthers.isPending}
            onClick={() => revokeOthers.mutate()}
          >
            {t('account.revokeOthers')}
          </Button>
        )}
        {revokeOthers.isSuccess && <p role="status">{t('account.revokedOthers')}</p>}
      </div>
      <MyNotifications />
      <div className="flex flex-col gap-3">
        <h3 className="font-medium">{t('account.passwordTitle')}</h3>
        <PasswordChangeForm onDone={() => void sessions.refetch()} />
      </div>
      {me.data.role === 'member' && <FlowReviews />}
    </>
  );
}
export default defineSection({ titleKey: 'settings:account.title', order: 10, component: Account });
