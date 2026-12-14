import { useId, type SelectHTMLAttributes } from 'react';

export function Select({
  label,
  hideLabel = false,
  className = '',
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { label: string; hideLabel?: boolean }) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'text-sm font-medium'}>
        {label}
      </label>
      <select
        id={id}
        className={`min-h-11 rounded-control border border-border bg-bg px-2 ${className}`}
        {...props}
      />
    </div>
  );
}
