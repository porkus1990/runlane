import { useConfirmedComplete } from '../../automation/state/confirmComplete.ts';
import { activeOrder, orderQuery } from '../../automation/api.ts';
import { useConfirm } from '../Confirmation.tsx';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { nextStep } from '../card/nextStep.ts';
import { boardQuery, useMoveCard } from '../../board/api.ts';
import type { BoardCard } from '../../board/types.ts';
import { cardRunsQuery, useRunAction } from '../../runs/api.ts';
import { Dialog } from '../Dialog.tsx';
import { Button } from '../Button.tsx';
import { Select } from '../Select.tsx';
import { RunActions } from '../run/RunActions.tsx';
import { errorText } from '../../lib/api.ts';
export function QuickActions({
  card,
  close,
  open,
}: {
  card: BoardCard;
  close: () => void;
  open: () => void;
}) {
  const { t } = useTranslation('card');
  const ask = useConfirm();
  const slug = card.ref.replace(/-\d+$/, '').toLowerCase();
  const order = useQuery(orderQuery(card.id));
  const managed = activeOrder(order.data?.intent);
  // With a state the card's own buttons act; the owner may still move it anywhere.
  const stated = !!order.data?.state;
  const locked = managed && !(stated && order.data?.can_manage);
  const board = useQuery(boardQuery(slug));
  const move = useMoveCard(slug, useConfirmedComplete());
  const runs = useQuery(cardRunsQuery(card.ref));
  const latest = runs.data?.runs.at(-1);
  const start = useRunAction();
  const step = nextStep({
    role: board.data?.columns.find((c) => c.id === card.column_id)?.role,
    run: latest,
  });
  const error = order.error ?? move.error ?? start.error ?? runs.error ?? board.error;
  return (
    <Dialog title={card.title} onClose={close}>
      <Button onClick={open}>{t('quick.open')}</Button>
      <Select
        label={t('column')}
        value={card.column_id}
        disabled={locked || order.isLoading || !!order.error || move.isPending}
        onChange={async (e) => {
          const column_id = e.target.value;
          if (
            board.data?.columns.find((c) => c.id === column_id)?.trigger?.on_enter ===
              'start_run' &&
            !(await ask(t('quick.trigger')))
          )
            return;
          move.mutate(
            { card, target: { column_id, before_id: null, after_id: null } },
            { onSuccess: close },
          );
        }}
      >
        {board.data?.columns.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </Select>
      {!managed &&
        !stated &&
        !order.isLoading &&
        !order.error &&
        !order.data?.plan_id &&
        latest && <RunActions key={latest.id} run={latest} onStarted={close} />}
      {!managed &&
        !stated &&
        !order.data?.plan_id &&
        (!order.data?.can_manage || order.data.policy.mode === 'off') &&
        !order.isLoading &&
        !order.error &&
        runs.data &&
        step === 'start' && (
          <Button
            variant="secondary"
            disabled={start.isPending}
            onClick={() => start.mutate({ type: 'start', cardRef: card.ref }, { onSuccess: close })}
          >
            {t('runs:list.start')}
          </Button>
        )}
      {error && (
        <p role="alert" className="text-danger">
          {errorText(t, error)}
        </p>
      )}
    </Dialog>
  );
}
