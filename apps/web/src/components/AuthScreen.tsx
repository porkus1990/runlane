import { Language } from './Language.tsx';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import './AuthScreen.css';

/** Centred card of the pages shown without a login. */
export function AuthScreen({ title, children }: { title: string; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <main className="auth-screen">
      <div className="auth-content">
        <div className="auth-heading">
          <strong>
            <img src="/icon.svg" width="32" height="32" alt="" />
            {t('appName')}
          </strong>
          <Language />
        </div>
        <section className="auth-form">
          <h1>{title}</h1>
          {children}
        </section>
      </div>
    </main>
  );
}
