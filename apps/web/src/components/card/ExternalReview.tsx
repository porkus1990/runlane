import { useConfirm } from '../Confirmation.tsx';
import { useMutation, useQueryClient, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api.ts';
import { isFinalStatus } from '@runlane/shared';
import type { CardDetail } from '../../board/types.ts';
import { cardRunsQuery } from '../../runs/api.ts';
import { Recovery } from '../Recovery.tsx';
export function ExternalReview({
  detail,
  owner,
  elsewhere = false,
}: {
  detail: CardDetail;
  owner: boolean;
  /** The buttons of the card's state decide; this only says what is open. */
  elsewhere?: boolean;
}) {
  const { t } = useTranslation('workspace');
  const ask = useConfirm();
  const client = useQueryClient();
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const runs = useQuery(cardRunsQuery(detail.card.ref));
  const save = useMutation({
    mutationFn: (body: { operation_id: string; performed: boolean; reason: string }) =>
      api('/cards/' + detail.card.id + '/resolve-external', { method: 'POST', body }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['card'] }),
  });
  return (
    <>
      {detail.external_pending?.map((op) => {
        const run = runs.data?.runs.find((r) => r.id === op.run_id);
        if (!run || !isFinalStatus(run.status)) return null;
        // The owner's next start settles this one; it only matters while a run waits for the answer.
        const waiting = runs.data?.runs.some((r) => r.status === 'queued');
        if (owner && op.tool === 'runner.shell-or-git' && !waiting) return null;
        return (
          <div key={op.id} className="notice amber" role="alert">
            <div>
              <h3>{t('verifyAction')}</h3>
              <p>
                {op.tool} · {op.id}
              </p>
              <p>{owner ? t('checkProvider') : t('owner')}</p>
              {owner && !(elsewhere && op.tool !== 'runner.shell-or-git') && (
                <>
                  <label className="grid gap-1">
                    {t('externalDecisionReason')}
                    <input
                      className="rounded-control border border-border bg-bg p-2"
                      maxLength={500}
                      value={reasons[op.id] ?? ''}
                      onChange={(event) => setReasons({ ...reasons, [op.id]: event.target.value })}
                    />
                  </label>
                  <div className="options">
                    {(op.tool === 'gmail.send' ? [true] : [true, false]).map((performed) => (
                      <button
                        key={String(performed)}
                        className="btn"
                        disabled={save.isPending || (reasons[op.id]?.trim().length ?? 0) < 8}
                        onClick={async () => {
                          if (await ask(t(performed ? 'confirmPerformed' : 'confirmAbsent')))
                            save.mutate({
                              operation_id: op.id,
                              performed,
                              reason: reasons[op.id]!,
                            });
                        }}
                      >
                        {t(performed ? 'performed' : 'absent')}
                      </button>
                    ))}
                  </div>
                </>
              )}
              {save.error && <Recovery error={save.error} />}
            </div>
          </div>
        );
      })}
    </>
  );
}
