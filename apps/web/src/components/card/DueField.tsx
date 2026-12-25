import type { CardUpdate } from '@runlane/shared';
import { useTranslation } from 'react-i18next';
import type { ApiCard } from '../../board/types.ts';
import { formatDateTime } from '../../i18n/format.ts';
import { Glyph } from '../Glyph.tsx';
import { TextField } from './TextField.tsx';
import { fromLocalInput, toLocalInput } from './values.ts';

/** The due date among the order details of a card. */
export function DueField({
  card,
  save,
  readOnly,
}: {
  card: ApiCard;
  save: (patch: CardUpdate, base?: CardUpdate) => Promise<unknown>;
  readOnly: boolean;
}) {
  const { t } = useTranslation('card');
  return (
    <div className="flex flex-col gap-1.5 py-1 text-[13px]">
      {readOnly ? (
        <>
          <span className="tk-key">
            <Glyph name="Clock3" size={16} />
            {t('due')}
          </span>
          <span>{card.due_at ? formatDateTime(card.due_at) : '–'}</span>
        </>
      ) : (
        <TextField
          label={t('due')}
          draftKey={card.id + ':due'}
          type="datetime-local"
          value={card.due_at ? toLocalInput(card.due_at) : ''}
          onSave={(value, base) =>
            save(
              { due_at: fromLocalInput(value) },
              // The field drops seconds; an unchanged value stays exact.
              {
                due_at:
                  card.due_at && toLocalInput(card.due_at) === base
                    ? card.due_at
                    : fromLocalInput(base),
              },
            )
          }
        />
      )}
    </div>
  );
}
