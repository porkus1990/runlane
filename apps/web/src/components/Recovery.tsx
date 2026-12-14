import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { recoveryFor } from '../lib/recovery.ts';
import { Button } from './Button.tsx';

export function Recovery({ error, readAgain }: { error: unknown; readAgain?: () => void }) {
  const { t } = useTranslation('recovery');
  const { code, kind, target, canRetry } = recoveryFor(error);
  return (
    <div role="alert" className="space-y-2 rounded-control border border-border p-3 text-sm">
      <p className="font-semibold">{t(kind)}</p>
      {target && (
        <Link className="text-accent underline" to={target}>
          {t('action.' + kind)}
        </Link>
      )}
      {canRetry && readAgain && (
        <Button variant="secondary" onClick={readAgain}>
          {t('retry')}
        </Button>
      )}
      {/^[a-z_]+\.[a-z_]+$/.test(code) && (
        <details>
          <summary>{t('details')}</summary>
          <code>{code}</code>
        </details>
      )}
    </div>
  );
}
