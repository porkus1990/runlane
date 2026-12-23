import { useId } from 'react';

/**
 * A fixed set of choices as checkboxes (project bounds, HS-5). Values that are stored but no longer
 * on the list stay visible and can only be removed.
 */
export function ChoiceList({
  label,
  hint,
  allowed,
  value,
  onChange,
}: {
  label: string;
  hint?: string;
  allowed: string[];
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const id = useId();
  const choices = [...allowed, ...value.filter((entry) => !allowed.includes(entry))];
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5" aria-describedby={hint ? id : undefined}>
      <legend className="text-sm font-medium">{label}</legend>
      {choices.length === 0 && <p className="text-sm text-muted">–</p>}
      {choices.map((entry) => {
        const checked = value.includes(entry);
        const permitted = allowed.includes(entry);
        return (
          <label key={entry} className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={checked}
              disabled={!permitted && !checked}
              onChange={() =>
                onChange(checked ? value.filter((v) => v !== entry) : [...value, entry])
              }
            />
            <span className="break-all">{entry}</span>
          </label>
        );
      })}
      {hint && (
        <p id={id} className="text-sm text-muted">
          {hint}
        </p>
      )}
    </fieldset>
  );
}
