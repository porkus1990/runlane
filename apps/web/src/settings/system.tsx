import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';

function SystemLink() {
  const { t } = useTranslation('system');
  return (
    <Link className="text-accent underline" to="/system">
      {t('open')}
    </Link>
  );
}

export default defineSection({
  ownerOnly: true,
  titleKey: 'system:title',
  order: 4,
  component: SystemLink,
});
