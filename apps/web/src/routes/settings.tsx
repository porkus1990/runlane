import { meQuery } from '../lib/auth.ts';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { defineRoute } from '../app/route.ts';
import type { SettingsSection } from '../app/section.ts';
import { Panel } from '../components/Panel.tsx';

const sections = Object.entries(
  import.meta.glob<SettingsSection>(['../settings/*.tsx', '!../settings/*.test.tsx'], {
    eager: true,
    import: 'default',
  }),
).sort(([, a], [, b]) => a.order - b.order);

function Settings() {
  const { t } = useTranslation('settings');
  const owner = useQuery(meQuery).data?.role === 'owner';
  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      {sections
        .filter(([, section]) => section.titleKey === 'settings:account.title' || owner)
        .map(([file, { titleKey, component: Section }]) => (
          <Panel key={file} className="flex flex-col gap-3">
            <h2 className="font-medium">{t(titleKey)}</h2>
            <Section />
          </Panel>
        ))}
    </div>
  );
}

export default defineRoute({
  path: '/settings',
  component: Settings,
  nav: { labelKey: 'settings:nav', order: 90 },
});
