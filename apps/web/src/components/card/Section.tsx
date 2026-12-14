import { Icon } from '../Icon.tsx';
import type { ReactNode } from 'react';

/** A collapsible block of the card panel. */
export function Section({
  title,
  open = false,
  children,
}: {
  title: string;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details open={open} className="group border-t border-border">
      <summary className="flex min-h-11 cursor-pointer items-center justify-between font-semibold">
        {title}
        <span className="group-open:rotate-90">
          <Icon name="right" />
        </span>
      </summary>
      <div className="pt-1 pb-3">{children}</div>
    </details>
  );
}
