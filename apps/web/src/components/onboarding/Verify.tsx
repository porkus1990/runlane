import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { errorText } from '../../lib/api.ts';
import { diagnosticsQuery } from '../../system/api.ts';
import { Button } from '../Button.tsx';

export function Verify() {
  const { t } = useTranslation('onboarding');
  const state = useQuery(diagnosticsQuery);
  return (
    <div className="flex flex-col items-start gap-2">
      {state.error && <p role="alert">{errorText(t, state.error)}</p>}
      {state.isPending && <p role="status">{t('common:loading')}</p>}
      {state.data?.agents.map((agent) => (
        <p key={agent.executor}>
          {t('card:agent.names.' + agent.executor, { defaultValue: agent.executor })} ·{' '}
          {t('system:reachability', agent)} · {t('system:login.' + agent.login)}
        </p>
      ))}
      <Button variant="secondary" disabled={state.isFetching} onClick={() => void state.refetch()}>
        {t('verify.title')}
      </Button>
      <Link to="/system" className="text-accent underline">
        {t('system:open')}
      </Link>
    </div>
  );
}
