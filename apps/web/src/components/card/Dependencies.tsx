import { useTranslation } from 'react-i18next';
import type { BoardData, CardDetail, CardLink } from '../../board/types.ts';
import { Select } from '../Select.tsx';

export function Dependencies({
  detail,
  board,
  onSave,
  onOpen,
}: {
  detail: CardDetail;
  board: BoardData;
  onSave: (dependsOn: string[]) => void;
  onOpen: (ref: string) => void;
}) {
  const { t } = useTranslation('card');
  const { card, dependencies, dependents } = detail;
  const candidates = board.cards.filter((c) => c.id !== card.id && !card.depends_on.includes(c.id));

  const link = (other: CardLink) => (
    <button
      type="button"
      className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control px-2 text-left hover:bg-surface-2"
      onClick={() => onOpen(other.ref)}
    >
      <span className="font-mono text-xs text-muted">{other.ref}</span>
      <span className="truncate">{other.title}</span>
      <span className={`ml-auto text-xs ${other.done ? 'text-success' : 'text-warning'}`}>
        {other.done ? t('depends.done') : t('depends.open')}
      </span>
    </button>
  );

  return (
    <div className="flex flex-col gap-2">
      <ul>
        {dependencies.map((other) => (
          <li key={other.id} className="flex items-center gap-1">
            {link(other)}
            <button
              type="button"
              className="size-11 cursor-pointer rounded-control text-xl hover:bg-surface-2"
              aria-label={t('depends.remove', { ref: other.ref })}
              onClick={() => onSave(card.depends_on.filter((id) => id !== other.id))}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      <Select
        label={t('depends.add')}
        value=""
        onChange={(e) => e.target.value && onSave([...card.depends_on, e.target.value])}
      >
        <option value="">{t('depends.choose')}</option>
        {candidates.map((c) => (
          <option key={c.id} value={c.id}>
            {c.ref} {c.title}
          </option>
        ))}
      </Select>
      {dependents.length > 0 && (
        <div>
          <h4 className="text-sm font-medium">{t('depends.dependents')}</h4>
          <ul>
            {dependents.map((other) => (
              <li key={other.id} className="flex">
                {link(other)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
