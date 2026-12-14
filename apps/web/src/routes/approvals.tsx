/** Everything that waits for a decision (PLAN 11.5); `/approvals/<id>` puts that one first. */
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { defineRoute } from '../app/route.ts';
import { approvalQuery, openApprovalsQuery, useLiveApprovals } from '../approvals/api.ts';
import { ApprovalItem } from '../components/approvals/ApprovalItem.tsx';
import { Panel } from '../components/Panel.tsx';
import { errorText } from '../lib/api.ts';

function Approvals() {
  const { t } = useTranslation('approvals');
  const { id } = useParams({ strict: false }) as { id?: string };
  const open = useQuery(openApprovalsQuery);
  const linked = useQuery({ ...approvalQuery(id ?? ''), enabled: id !== undefined });
  useLiveApprovals();
  const others = open.data?.filter((a) => a.id !== id) ?? [];
  const error = open.error ?? linked.error;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      {error && (
        <p role="alert" className="text-danger">
          {errorText(t, error)}
        </p>
      )}
      {linked.data && <ApprovalItem key={linked.data.id} approval={linked.data} link />}
      {others.map((approval) => (
        <ApprovalItem key={approval.id} approval={approval} link />
      ))}
      {open.data && others.length === 0 && !linked.data && (
        <Panel className="text-center text-muted">{t('empty')}</Panel>
      )}
    </div>
  );
}

export default defineRoute({
  path: '/approvals/{-$id}',
  component: Approvals,
  nav: { labelKey: 'approvals:nav', order: 20 },
});
