import { useMutation } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiRequestError, errorText } from '../../lib/api.ts';
import { ConfirmationDialog } from '../Confirmation.tsx';
import { removalConfirmed, type RemoveMode } from './member.ts';

/** Owner action: removes a member (history merges into "Deleted user") or anonymises the account. */
export function RemoveDialog({
  member,
  onDone,
  onCancel,
}: {
  member: { id: string; name: string; email: string };
  onDone: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation('settings');
  const [mode, setMode] = useState<RemoveMode>('remove');
  const [typed, setTyped] = useState('');
  const inputId = useId();
  const remove = useMutation({
    mutationFn: () => api(`/team/${member.id}`, { method: 'DELETE', body: { mode } }),
    onSuccess: onDone,
    gcTime: 0,
  });
  const lastOwner =
    remove.error instanceof ApiRequestError && remove.error.code === 'auth.last_owner';
  const modes: RemoveMode[] = ['remove', 'anonymize'];
  return (
    <ConfirmationDialog
      destructive
      title={t('team.removeTitle')}
      message={t('team.removeIntro', { name: member.name })}
      confirmLabel={t(
        mode === 'remove' ? 'team.removeConfirmRemove' : 'team.removeConfirmAnonymize',
      )}
      busy={remove.isPending}
      confirmDisabled={!removalConfirmed(mode, typed, member.email)}
      onConfirm={() => remove.mutate()}
      onCancel={onCancel}
    >
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">{t('team.modeLegend')}</legend>
        {modes.map((value) => (
          <label key={value} className="flex items-start gap-2 text-sm">
            <input
              type="radio"
              name="remove-mode"
              className="mt-1 size-4"
              checked={mode === value}
              onChange={() => setMode(value)}
            />
            <span>
              <span className="font-medium">
                {t(value === 'remove' ? 'team.modeRemove' : 'team.modeAnonymize')}
              </span>
              <br />
              <span className="text-muted">
                {t(value === 'remove' ? 'team.modeRemoveHelp' : 'team.modeAnonymizeHelp')}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      {mode === 'remove' && (
        <div className="grid gap-1.5">
          <label htmlFor={inputId} className="text-sm font-medium">
            {t('team.removeEmail')}
          </label>
          <input
            id={inputId}
            autoComplete="off"
            value={typed}
            aria-describedby={`${inputId}-hint`}
            onChange={(event) => setTyped(event.target.value)}
            className="min-h-11 w-full min-w-0 rounded-control border border-border bg-bg px-3"
          />
          <p id={`${inputId}-hint`} className="text-sm text-muted break-all">
            {t('team.removeEmailHint', { email: member.email })}
          </p>
        </div>
      )}
      {remove.error && (
        <div role="alert" className="grid gap-1 text-danger">
          <p>{errorText(t, remove.error)}</p>
          {lastOwner && <p>{t('team.lastOwnerHelp')}</p>}
        </div>
      )}
    </ConfirmationDialog>
  );
}
