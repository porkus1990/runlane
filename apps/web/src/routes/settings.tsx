import { lazy, Suspense } from 'react';
import { useTranslation } from 'react-i18next';
import { defineRoute } from '../app/route.ts';

const Page = lazy(() => import('../components/SettingsPage.tsx'));
function Settings() {
  const { t } = useTranslation('common');
  return (
    <Suspense fallback={<p role="status">{t('loading')}</p>}>
      <Page />
    </Suspense>
  );
}
export default defineRoute({
  path: '/settings',
  component: Settings,
  nav: { labelKey: 'settings:nav', order: 90 },
});
