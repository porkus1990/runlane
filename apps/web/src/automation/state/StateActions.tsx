/** What each button of a card state does. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { CardState, WorkAction } from '@runlane/shared/work-state';
import { cardApprovalsQuery } from '../../approvals/api.ts';
import type { ApiCard, CardDetail } from '../../board/types.ts';
import { Button } from '../../components/Button.tsx';
import { useConfirm } from '../../components/Confirmation.tsx';
import { Dialog } from '../../components/Dialog.tsx';
import { MergeDialog } from '../../components/card/MergeButton.tsx';
import { canReview } from '../../components/card/Review.tsx';
import { api, errorText } from '../../lib/api.ts';
import { requestId } from '../../lib/request-id.ts';
import { cardRunsQuery } from '../../runs/api.ts';
import { orderQuery, refreshOrders, type OrderAction } from '../api.ts';
import { confirmedComplete } from './confirmComplete.ts';
import { StateButtonRow } from './StateView.tsx';

type Card = Pick<ApiCard, 'id' | 'ref' | 'pr'> & { archived?: boolean };

export interface StateHandlers {
  /** Where `answer` and `decide` happen: in the card, or by opening it. */
  onAnswer: () => void;
  onDecide?: () => void;
  /** Shows the changes where the review page cannot (no GitHub pull request). */
  onChanges: () => void;
}

export function StateActions({
  card,
  state,
  mayReview,
  primaryOnly = false,
  className = '',
  onAnswer,
  onDecide,
  onChanges,
}: StateHandlers & {
  card: Card;
  state: CardState;
  mayReview: boolean;
  primaryOnly?: boolean;
  className?: string;
}) {
  const { t } = useTranslation(['state', 'runs']);
  const client = useQueryClient();
  const navigate = useNavigate();
  const ask = useConfirm();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [dialog, setDialog] = useState<WorkAction | null>(null);

  async function command(action: OrderAction, extra: { text?: string; confirm?: boolean } = {}) {
    // The version the command is based on is read right before it.
    const order = await client.fetchQuery({ ...orderQuery(card.id), staleTime: 0 });
    await api(`/cards/${card.id}/automation`, {
      method: 'POST',
      body: {
        action,
        version: order.intent?.version ?? 0,
        policy_version: order.policy.version,
        operation_id: requestId(),
        ...extra,
      },
    });
  }

  async function attempt(work: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
      // A dropped reply might have been carried out, so everything is read again.
      void refreshOrders(client);
      void client.invalidateQueries({ queryKey: ['approvals'] });
    }
  }

  const latestRun = async () =>
    (await client.fetchQuery({ ...cardRunsQuery(card.ref), staleTime: 0 })).runs.at(-1);
  const slug = card.ref.replace(/-\d+$/, '').toLowerCase();

  const onAction = (action: WorkAction) => {
    switch (action) {
      case 'view_run':
        return void attempt(async () => {
          const run = await latestRun();
          if (run) await navigate({ to: '/runs/' + run.id });
        });
      case 'cancel':
        return void attempt(async () => {
          if (!(await ask(t('runs:actions.confirmCancel')))) return;
          const run = await latestRun();
          if (run) await api(`/runs/${run.id}/cancel`, { method: 'POST' });
        });
      case 'stop':
        return void attempt(async () => {
          const accepted = await ask({
            title: card.ref + ' · ' + t('action.stop'),
            message: t('confirm.stop'),
            confirmLabel: t('action.stop'),
          });
          if (accepted) await command('revoke');
        });
      case 'complete':
        return void attempt(() =>
          confirmedComplete(t, ask, card.ref, (confirm) =>
            command('complete', confirm ? { confirm } : {}),
          ),
        );
      case 'let_decide':
        return void attempt(() => command('let_decide'));
      case 'resume_approval':
        return void attempt(async () => {
          const list = await client.fetchQuery({ ...cardApprovalsQuery(card.ref), staleTime: 0 });
          const paused = list.find((a) => a.paused);
          if (paused) await api(`/approvals/${paused.id}/resume`, { method: 'POST' });
        });
      case 'decide':
        if (onDecide) return onDecide();
        return void attempt(async () => {
          const list = await client.fetchQuery({ ...cardApprovalsQuery(card.ref), staleTime: 0 });
          const open = list.find((a) => a.status === 'pending');
          if (open) await navigate({ to: '/approvals/' + open.id });
          else onAnswer();
        });
      case 'answer':
        return onAnswer();
      case 'view_changes':
        if (!canReview(card) || !mayReview) return onChanges();
        return void navigate({
          to: '/tasks/' + slug + '/' + card.ref,
          search: { review: true },
          state: { fromWorkspace: '/board' },
        });
      case 'merge':
      case 'continue':
      case 'confirm_performed':
      case 'confirm_not_performed':
        setError(null);
        return setDialog(action);
      case 'view_pr':
      case 'open_pr':
        return;
    }
  };

  const close = () => setDialog(null);
  return (
    <>
      {error !== null && (
        <p role="alert" className="basis-full text-sm text-danger [overflow-wrap:anywhere]">
          {errorText(t, error)}
        </p>
      )}
      <StateButtonRow
        state={state}
        prUrl={card.pr?.url}
        onAction={onAction}
        busy={busy}
        primaryOnly={primaryOnly}
        className={className}
      />
      {dialog === 'merge' && card.pr && (
        <MergeDialog cardId={card.id} pr={card.pr} onClose={close} />
      )}
      {dialog === 'continue' && (
        <ContinueDialog
          cardRef={card.ref}
          busy={busy}
          error={error}
          onClose={close}
          onSend={(text) =>
            void attempt(async () => {
              await command('continue', text ? { text } : {});
              close();
            })
          }
        />
      )}
      {(dialog === 'confirm_performed' || dialog === 'confirm_not_performed') && (
        <ExternalDialog card={card} performed={dialog === 'confirm_performed'} onClose={close} />
      )}
    </>
  );
}

const field = 'w-full min-w-0 rounded-control border border-border bg-bg p-3';

function ContinueDialog({
  cardRef,
  busy,
  error,
  onSend,
  onClose,
}: {
  cardRef: string;
  busy: boolean;
  error: unknown;
  onSend: (text: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('state');
  const [text, setText] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSend(text.trim());
  };
  return (
    <Dialog title={cardRef + ' · ' + t('action.continue')} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <label className="flex flex-col gap-1">
          {t('continue.label')}
          <textarea
            data-autofocus
            rows={4}
            maxLength={20_000}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className={field}
          />
        </label>
        {error !== null && (
          <p role="alert" className="text-danger">
            {errorText(t, error)}
          </p>
        )}
        <Button type="submit" className="self-start" disabled={busy}>
          {t('continue.send')}
        </Button>
      </form>
    </Dialog>
  );
}

/** A call of a plugin without a known outcome: the owner says what happened, and why. */
function ExternalDialog({
  card,
  performed,
  onClose,
}: {
  card: Card;
  performed: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation('state');
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const detail = useQuery({
    queryKey: ['card', card.ref.toUpperCase()],
    queryFn: () => api<CardDetail>(`/cards/${card.ref}`),
  });
  const op = detail.data?.external_pending?.find((o) => o.tool !== 'runner.shell-or-git');
  // A sent mail cannot be released for a repeat; the server refuses it.
  const impossible = !performed && op?.tool === 'gmail.send';
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!op) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/cards/${card.id}/resolve-external`, {
        method: 'POST',
        body: { operation_id: op.id, performed, reason: reason.trim() },
      });
      onClose();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
      void refreshOrders(client);
    }
  };
  const action = performed ? 'confirm_performed' : 'confirm_not_performed';
  return (
    <Dialog title={card.ref + ' · ' + t('action.' + action)} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3 [overflow-wrap:anywhere]">
        <p>{t(impossible ? 'external.mail' : 'external.check', { tool: op?.tool ?? '' })}</p>
        <label className="flex flex-col gap-1">
          {t('external.reason')}
          <input
            data-autofocus
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className={field}
          />
        </label>
        {(error ?? detail.error) !== null && (
          <p role="alert" className="text-danger">
            {errorText(t, error ?? detail.error)}
          </p>
        )}
        <Button
          type="submit"
          className="self-start"
          disabled={busy || !op || impossible || reason.trim().length < 8}
        >
          {t('action.' + action)}
        </Button>
      </form>
    </Dialog>
  );
}
