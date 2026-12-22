import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';
import { projectsQuery } from '../board/api.ts';
import { GithubAppSettings } from '../components/automation-links/GithubAppSettings.tsx';
import { WebhookSettings } from '../components/automation-links/WebhookSettings.tsx';
import { errorText } from '../lib/api.ts';

function AutomationLinks() {
  const { t } = useTranslation('automation-links');
  const projects = useQuery(projectsQuery);
  if (projects.error) return <p role="alert">{errorText(t, projects.error)}</p>;
  if (!projects.data) return <p role="status">{t('common:loading')}</p>;
  const active = projects.data.filter(({ archived }) => !archived);
  return (
    <>
      <GithubAppSettings projects={active} />
      <WebhookSettings projects={active} />
    </>
  );
}

export default defineSection({
  ownerOnly: true,
  titleKey: 'automation-links:title',
  order: 22,
  component: AutomationLinks,
});
