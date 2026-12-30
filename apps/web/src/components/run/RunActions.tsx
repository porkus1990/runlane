import { orderQuery } from '../../automation/api.ts';
import { useConfirm } from '../Confirmation.tsx';
import { useQuery } from '@tanstack/react-query';
import { meQuery } from '../../lib/auth.ts';
import { Recovery } from '../Recovery.tsx';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isFinalStatus } from '@runlane/shared';
import { useRunAction, type RunSummary } from '../../runs/api.ts';
import { Button } from '../Button.tsx';
import { TextAction } from './TextAction.tsx';

/** Answer, cancel, retry and rework, depending on the state of the run. */
export function RunActions({
  run,
  onStarted,
  answer = true,
}: {
  run: RunSummary;
  /** `false` where another field answers the question (the comments of the card). */
  answer?: boolean;
  /** A retry or rework created a new run. */
  onStarted?: (run: RunSummary) => void;
}) {
  const { t } = useTranslation('runs');
  const ask = useConfirm();
  const action = useRunAction();
  const owner = useQuery(meQuery).data?.role === 'owner';
  const order = useQuery(orderQuery(run.card_id, answer && run.status === 'needs_input'));
  const [reworking, setReworking] = useState(false);
  const final = isFinalStatus(run.status);
  const interrupted = run.exit_reason === 'interrupted';
  const retryable = !interrupted && final && run.status !== 'succeeded';

  return (
    <div className="flex flex-col gap-2">
      {answer && run.status === 'needs_input' && (
        <TextAction
          label={t('answer.label')}
          submit={t('answer.send')}
          pending={action.isPending}
          onSubmit={(text, done) =>
            action.mutate(
              {
                type: 'input',
                id: run.id,
                text,
                ...(order.data?.decision ? { question_id: order.data.decision.question_id } : {}),
              },
              { onSuccess: done },
            )
          }
        />
      )}
      <div className="flex flex-wrap gap-2">
        {owner && run.status === 'running' && (
          <Button
            variant="secondary"
            disabled={action.isPending}
            onClick={async () => {
              if (await ask(t('control.confirm'))) action.mutate({ type: 'interrupt', id: run.id });
            }}
          >
            {t('control.interrupt')}
          </Button>
        )}
        {!final && (
          <Button
            variant="secondary"
            disabled={action.isPending}
            onClick={async () => {
              if (await ask(t('actions.confirmCancel')))
                action.mutate({ type: 'cancel', id: run.id });
            }}
          >
            {t('actions.cancel')}
          </Button>
        )}
        {retryable && (
          <Button
            disabled={action.isPending}
            onClick={() =>
              action.mutate({ type: 'retry', id: run.id }, { onSuccess: (r) => onStarted?.(r.run) })
            }
          >
            {t('actions.retry')}
          </Button>
        )}
        {final && (
          <Button
            variant="secondary"
            aria-expanded={reworking}
            onClick={() => setReworking(!reworking)}
          >
            {t(interrupted ? 'control.resume' : 'actions.rework')}
          </Button>
        )}
      </div>
      {final && reworking && (
        <TextAction
          label={t(interrupted ? 'control.note' : 'rework.label')}
          submit={t(interrupted ? 'control.start' : 'rework.send')}
          pending={action.isPending}
          onSubmit={(feedback, done) =>
            action.mutate(
              { type: 'rework', id: run.id, feedback },
              {
                onSuccess: (r) => {
                  done();
                  setReworking(false);
                  onStarted?.(r.run);
                },
              },
            )
          }
        />
      )}
      {action.error && <Recovery error={action.error} />}
    </div>
  );
}
