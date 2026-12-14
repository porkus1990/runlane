import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';
import { meQuery } from '../lib/auth.ts';

function Account() {
  const { t } = useTranslation('settings');
  const me = useQuery(meQuery);
  if (!me.data) return null;
  return <p>{t('account.signedInAs', { name: me.data.name, email: me.data.email })}</p>;
}

export default defineSection({ titleKey: 'settings:account.title', order: 10, component: Account });
