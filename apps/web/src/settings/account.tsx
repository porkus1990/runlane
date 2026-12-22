import { Glyph, initials } from '../components/Glyph.tsx';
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
          {t('team.sessions')}
          {sessions.data && <span className="settings-count">{sessions.data.sessions.length}</span>}
        </h3>
        {failure && <p role="alert">{errorText(t, failure)}</p>}
        {sessions.data?.sessions.map((s) => (
          <div className="settings-session" key={s.id}>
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
            <time className="text-muted" dateTime={s.expires_at}>
              {t('team.until', { date: formatDateTime(s.expires_at) })}
            </time>
          </div>
        ))}
      </div>
      {me.data.role === 'member' && <FlowReviews />}
    </>
  );
}
export default defineSection({ titleKey: 'settings:account.title', order: 10, component: Account });
