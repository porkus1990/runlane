import type { ReactNode } from 'react';

export function Panel({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-panel border border-border bg-surface p-5 ${className}`}>
      {children}
    </section>
  );
}
