/** Everything that waits for a decision (PLAN 11.5); `/approvals/<id>` puts that one first. */
import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import {
  APPROVAL_LIMIT,
  approvalQuery,
  openApprovalsQuery,
  useLiveApprovals,
} from '../approvals/api.ts';
import { ApprovalItem } from '../components/approvals/ApprovalItem.tsx';
import { Glyph } from '../components/Glyph.tsx';
import { LimitNotice } from '../components/LimitNotice.tsx';
import { Panel } from '../components/Panel.tsx';
import { errorText } from '../lib/api.ts';
import '../styles/operations.css';

function Approvals() {
  const { t } = useTranslation('approvals');
  const { id } = useParams({ strict: false }) as { id?: string };
  const open = useQuery(openApprovalsQuery);
  const linked = useQuery({ ...approvalQuery(id ?? ''), enabled: id !== undefined });
  useLiveApprovals();
  const others = open.data?.filter((a) => a.id !== id) ?? [];
  const error = open.error ?? linked.error;
  const loading = open.isPending || (id !== undefined && linked.isPending);

  return (
    <div className="ops-page approvals-page">
      <h1 className="ops-title">{t('title')}</h1>
      {loading && (
        <p role="status" className="text-muted">
          {t('common:loading')}
        </p>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {errorText(t, error)}
        </p>
      )}
      <LimitNotice count={APPROVAL_LIMIT} show={(open.data?.length ?? 0) >= APPROVAL_LIMIT} />
      {linked.data && <ApprovalItem key={linked.data.id} approval={linked.data} link />}
      {others.map((approval) => (
        <ApprovalItem key={approval.id} approval={approval} link />
      ))}
      {!loading && !error && others.length === 0 && !linked.data && (
        <Panel className="ops-empty">
          <span className="ops-icon">
            <Glyph name="CheckCheck" size={20} />
          </span>
          <p role="status">{t('empty')}</p>
        </Panel>
      )}
    </div>
  );
}

export default Approvals;
