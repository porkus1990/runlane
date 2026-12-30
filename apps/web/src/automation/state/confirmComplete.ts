/** "Done" while an agent is at work or the pull request is open asks once, then repeats. */
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useConfirm, type ConfirmOptions } from '../../components/Confirmation.tsx';
import { ApiRequestError } from '../../lib/api.ts';

/** `false`: the owner said no, so nothing changed. */
export async function confirmedComplete(
  t: TFunction,
  ask: (options: ConfirmOptions) => Promise<boolean>,
  ref: string,
  send: (confirm: boolean) => Promise<unknown>,
): Promise<boolean> {
  try {
    await send(false);
    return true;
  } catch (error) {
    if (!(error instanceof ApiRequestError) || error.code !== 'automation.confirm_complete')
      throw error;
    const open = (error.details ?? {}) as { running?: boolean; open_pr?: boolean };
    const which = open.running ? (open.open_pr ? 'both' : 'running') : 'openPr';
    const accepted = await ask({
      title: ref + ' · ' + t('state:confirm.title'),
      message: t('state:confirm.' + which),
      confirmLabel: t('state:confirm.yes'),
      destructive: !!open.running,
    });
    if (!accepted) return false;
    await send(true);
    return true;
  }
}

export type CompleteAsker = (
  ref: string,
  send: (confirm: boolean) => Promise<unknown>,
) => Promise<unknown>;

export function useConfirmedComplete(): CompleteAsker {
  const ask = useConfirm();
  const { t } = useTranslation('state');
  return (ref, send) => confirmedComplete(t, ask, ref, send);
}
