/** The approvals of one card, in its panel: open ones in full, decided ones folded away. */
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { cardApprovalsQuery, useLiveApprovals } from '../../approvals/api.ts';
import { ApprovalItem } from './ApprovalItem.tsx';

export function CardApprovals({
  cardRef,
  noResume = false,
}: {
  cardRef: string;
  /** "Resume" is the card's main button. */
  noResume?: boolean;
}) {
  const { t } = useTranslation('approvals');
  const approvals = useQuery(cardApprovalsQuery(cardRef));
  useLiveApprovals();
  if (!approvals.data?.length) return null;
  const open = approvals.data.filter((a) => a.status === 'pending' || a.paused);
  const done = approvals.data.filter((a) => !open.includes(a));
  return (
    <section
      id="card-approvals"
      tabIndex={-1}
      aria-label={t('title')}
      className="flex shrink-0 flex-col gap-2"
    >
      <h3 className="font-semibold">{t('title')}</h3>
      {open.map((approval) => (
        <ApprovalItem key={approval.id} approval={approval} noResume={noResume} />
      ))}
      {done.length > 0 && (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm text-muted">
            {t('decided', { count: done.length })}
          </summary>
          <div className="flex flex-col gap-2">
            {done.map((approval) => (
              <ApprovalItem key={approval.id} approval={approval} />
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
