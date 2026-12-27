import { useId, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { SyncHint } from '../../sync/api.ts';
import { diffSegments, isLong } from '../../sync/diff.ts';
import { Check } from '../Check.tsx';
import { fieldLabel } from './fieldLabel.ts';
import { ValueBox } from './ValueBox.tsx';

/** One changed field: the choice, and the Runlane value next to the source value. */
export function HintField({
  hint,
  source,
  checked,
  disabled,
  onChange,
}: {
  hint: SyncHint;
  source: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const { t } = useTranslation('sync');
  const noteId = useId();
  const field = fieldLabel(t, hint.field);
  const diff = useMemo(
    () =>
      hint.local !== null && hint.external !== null && (isLong(hint.local) || isLong(hint.external))
        ? diffSegments(hint.local, hint.external)
        : null,
    [hint.local, hint.external],
  );
  return (
    <li
      aria-label={field}
      aria-describedby={hint.local_changed ? noteId : undefined}
      className="flex flex-col gap-1 border-t border-border pt-2"
    >
      <Check label={field} checked={checked} disabled={disabled} onChange={onChange} />
      {hint.local_changed && (
        <p id={noteId} className="text-sm text-warning">
          {t('hints.localChanged')}
        </p>
      )}
      <div className="flex flex-col gap-2 sm:flex-row">
        <ValueBox
          label={t('hints.local')}
          value={hint.local}
          segments={diff?.before}
          note={t('conflicts.localMissing')}
        />
        <ValueBox
          label={t('hints.external', { source })}
          value={hint.external}
          segments={diff?.after}
          note={t(
            hint.external_error === 'missing'
              ? 'conflicts.externalMissing'
              : 'conflicts.externalUnreadable',
          )}
        />
      </div>
    </li>
  );
}
