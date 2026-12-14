import { Language } from './Language.tsx';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Panel } from './Panel.tsx';

/** Centred card of the pages shown without a login. */
export function AuthScreen({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <main className="mx-auto flex min-h-dvh max-w-sm flex-col justify-center gap-4 p-4">
      <p className="text-center font-semibold text-accent">{t('appName')}</p>
      <Panel className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold">{title}</h1>
        {children}
      </Panel>
      <div className="self-center">
        <Language />
      </div>
    </main>
  );
}
