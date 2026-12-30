import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { WorkCard } from '../board/workspace.ts';
import { queueText } from '../components/run/queueText.ts';
import { formatDateTime } from '../i18n/format.ts';
import { intentLabel } from './reasons.ts';
import { stateSentence } from './state/cardState.ts';

export function CauseGroup({
  first,
  count,
  children,
}: {
  first: WorkCard;
  count: number;
  children: ReactNode;
}) {
  const { t } = useTranslation('orders');
  if (count === 1) return children;
  const reason = first.state?.code ?? first.queueReason ?? first.intentReason;
  return (
    <details className="shared-cause">
      <summary>
        <b>
          {first.state
            ? stateSentence(t, first.state)
            : first.queueReason
              ? queueText(t, first)
              : first.intentReason
                ? intentLabel(t, first.intentReason)
                : t('unknown')}
        </b>
        <span className="text-sm text-muted">{t('affected', { count })}</span>
      </summary>
      <p className="text-sm text-muted">
        {t('responsibility')} · {t('resolve.' + reason, { defaultValue: t('resolve.other') })}{' '}
        {first.intentNextAt
          ? t('next', { time: formatDateTime(first.intentNextAt) })
          : t('checkOnChange')}
      </p>
      {children}
    </details>
  );
}
