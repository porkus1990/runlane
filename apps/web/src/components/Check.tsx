/** A checkbox or radio button with a label that is large enough to touch. */
export function Check({
  label,
  checked,
  onChange,
  radio,
  disabled,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Name of the group; turns the box into a radio button. */
  radio?: string;
  disabled?: boolean;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3">
      <input
        type={radio ? 'radio' : 'checkbox'}
        name={radio}
        className="size-5 accent-(--accent)"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}
