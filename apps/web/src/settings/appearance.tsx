import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';
import { Language } from '../components/Language.tsx';
import { Theme } from '../components/Theme.tsx';

function Appearance() {
  const { t } = useTranslation();
  return (
    <>
      <p className="text-sm text-muted">{t('theme.hint')}</p>
      <div className="flex flex-wrap items-center gap-3">
        <Theme />
        <Language />
      </div>
    </>
  );
}

export default defineSection({
  titleKey: 'settings:appearance.title',
  order: 5,
  component: Appearance,
});
