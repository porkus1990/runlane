import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { defineRoute } from '../app/route.ts';
import { projectsQuery } from '../board/api.ts';
import { Overview } from '../components/home/Overview.tsx';
import { errorText } from '../lib/api.ts';
function Inbox() {
  const { t } = useTranslation();
  const projects = useQuery(projectsQuery);
  if (projects.error) return <p role="alert">{errorText(t, projects.error)}</p>;
  return projects.data ? <Overview projects={projects.data} inbox /> : <p>{t('loading')}</p>;
}
export default defineRoute({
  path: '/inbox',
  component: Inbox,
  nav: { labelKey: 'home:desk.inbox', order: 11 },
});
