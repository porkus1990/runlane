import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';

import type { CardDetail, CardLink } from '../board/types.ts';
import { requestId } from '../lib/request-id.ts';
import { errorText } from '../lib/api.ts';
import { Button } from '../components/Button.tsx';
import { useConfirm } from '../components/Confirmation.tsx';
import { Glyph } from '../components/Glyph.tsx';
import { formatDateTime, formatUsd } from '../i18n/format.ts';
import {
  activeOrder,
  policyExpired,
  orderQuery,
  useOrderAction,
  type OrderAction,
  type TicketAutomation,
} from './api.ts';
import { intentLabel } from './reasons.ts';
import type { CardState } from '@runlane/shared/work-state';
import { StateBadge, StateSentence } from './state/StateView.tsx';

type Ticket = Pick<CardDetail['card'], 'id' | 'ref' | 'updated_at'>;

function PartStatus({ part, parent }: { part: CardLink; parent: string }) {
  const { t } = useTranslation('orders');
  const order = useQuery(orderQuery(part.id));
  if (order.error) return <p role="alert">{errorText(t, order.error)}</p>;
  if (!order.data) return <p>{t('common:loading')}</p>;
  const { intent } = order.data;
  if (!intent || intent.parent_id !== parent) return <span>{t('separate')}</span>;
  // With a state the part is handled in its own card.
  if (order.data.state)
    return (
      <div className="flex min-w-0 flex-col items-start gap-1">
        <StateBadge state={order.data.state} />
        <StateSentence state={order.data.state} />
      </div>
    );
  return (
    <>
      <p>{intentLabel(t, intent.reason)}</p>
      {activeOrder(intent) && order.data.can_manage && (
        <div className="flex flex-wrap gap-2">
          <OrderActions order={order.data} card={part} disabled={false} />
        </div>
      )}
    </>
  );
}

function Parts({ items, parent }: { items: CardLink[]; parent: string }) {
  const { t } = useTranslation('orders');
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <details>
      <summary className="cursor-pointer font-medium">
        {t('progress', { count: items.length, finished: items.filter((i) => i.done).length })}
      </summary>
      {items.map((part) => (
        <div key={part.id} className="flex flex-col items-start gap-1">
          <button
            type="button"
            className="min-h-10 text-left underline"
            aria-expanded={part.id === selected}
            onClick={() => setSelected(part.id === selected ? null : part.id)}
          >
            {part.ref} · {part.title}
          </button>
          {part.id === selected && <PartStatus part={part} parent={parent} />}
        </div>
      ))}
    </details>
  );
}

export function OrderStatus({
  order,
  code,
  parts = [],
  state,
  projectId,
}: {
  order: TicketAutomation;
  code: boolean;
  parts?: CardLink[] | undefined;
  state?: CardState | undefined;
  projectId?: string;
}) {
  const { t } = useTranslation('orders');
  const { policy, intent } = order;
  if (!intent) return null;
  return (
    <section
      aria-label={t('title')}
      className="mb-4 flex min-w-0 flex-col gap-2 rounded-panel border border-border bg-surface-2 p-4 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        {state ? (
          <StateBadge state={state} />
        ) : (
          <>
            <Glyph name="Activity" size={16} />
            <strong>
              {t(
                ['open_points', 'question', 'merge_yours', 'usage_limit'].includes(intent.reason)
                  ? 'badge.' + intent.reason
                  : 'state.' + intent.state,
              )}
            </strong>
          </>
        )}
        <span className="text-muted">
          {t('goalIs', { goal: code ? t('goal.' + intent.goal) : t('researchGoal') })}
        </span>
      </div>
      {state ? (
        <div role="status">
          <StateSentence state={state} {...(projectId && { projectId })} />
        </div>
      ) : (
        <p role="status">
          {intent.state === 'observed' && intent.reason === 'queued'
            ? t('wouldQueue')
            : intentLabel(t, intent.reason)}
        </p>
      )}
      {order.cost && policy.budget_usd !== null && intent.state !== 'observed' && (
        <p className="text-muted">
          {t('costs', {
            spent: formatUsd(order.cost.spent / 1e6),
            reserved: formatUsd(order.cost.reserved / 1e6),
          })}
          {order.cost.uncertain && <span className="text-warning"> {t('uncertain')}</span>}
        </p>
      )}
      {intent.series && activeOrder(intent) && <p>{t('takeSeries')}</p>}
      {intent.next_at && (!state || state.id === 'wait' || state.id === 'hold') && (
        <p className="text-muted">{t('next', { time: formatDateTime(intent.next_at) })}</p>
      )}
      {activeOrder(intent) && (
        <>
          {policy.paused && (!state || state.id === 'run') && (
            <p className="text-warning">{t('pauseHint')}</p>
          )}
          {!state && <p className="text-muted">{t('editWarning')}</p>}
        </>
      )}
      {parts.length > 0 && <Parts items={parts} parent={intent.card_id} />}
    </section>
  );
}

export function OrderActions({
  order,
  card,
  disabled,
  starting = false,
  series = false,
  hasRun = false,
  retryAllowed = false,
}: {
  order: TicketAutomation;
  card: Ticket | Pick<CardLink, 'id' | 'ref'>;
  disabled: boolean;
  starting?: boolean;
  series?: boolean;
  hasRun?: boolean;
  retryAllowed?: boolean;
}) {
  const { t } = useTranslation('orders');
  const ask = useConfirm();
  const action = useOrderAction();
  const { intent, policy } = order;
  if (!order.can_manage) return null;
  const send = async (a: OrderAction) => {
    if (a === 'cancel' || a === 'revoke' || a === 'retry' || a === 'start_series') {
      if (
        !(await ask({
          title: card.ref + ' · ' + t('action.' + a),
          message: t('confirm.' + a),
          confirmLabel: t('action.' + a),
          destructive: a === 'cancel' || a === 'revoke',
        }))
      )
        return;
    }
    action.mutate({
      id: card.id,
      body: {
        action: a,
        operation_id: requestId(),
        version: intent?.version ?? 0,
        policy_version: policy.version,
        ...(a === 'start' || a === 'start_series' || a === 'retry'
          ? 'updated_at' in card
            ? { updated_at: card.updated_at }
            : {}
          : {}),
      },
    });
  };
  const button = (a: OrderAction, primary = false) => (
    <Button
      variant={primary ? 'primary' : 'secondary'}
      className={primary ? 'brand' : ''}
      disabled={
        disabled ||
        action.isPending ||
        (['start', 'start_series', 'retry'].includes(a) && (policy.paused || policyExpired(policy)))
      }
      onClick={() => void send(a)}
    >
      {a === 'start' && policy.mode === 'observe' ? t('observe') : t('action.' + a)}
    </Button>
  );
  return (
    <>
      {action.error && (
        <p role="alert" className="basis-full text-danger">
          {errorText(t, action.error)}
        </p>
      )}
      {starting
        ? button(series ? 'start_series' : 'start', policy.mode !== 'observe')
        : intent &&
          activeOrder(intent) && (
            <>
              {intent.state === 'paused' ? button('resume', true) : button('pause')}
              {intent.state === 'decision' &&
                retryAllowed &&
                !intent.series &&
                !intent.parent_id &&
                !order.plan_id &&
                !hasRun &&
                'updated_at' in card &&
                ['auto', 'pr'].includes(policy.mode) &&
                button('retry', true)}
              {button('revoke')}
              {(hasRun ||
                (!('updated_at' in card) && ['running', 'queued'].includes(intent.state))) &&
                button('cancel')}
            </>
          )}
    </>
  );
}
