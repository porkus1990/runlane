/** Projects that were put away, each with its way back. Owner only. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { ProjectSummary } from '../../board/types.ts';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';

export function ArchivedProjects() {
  const { t } = useTranslation('project');
  const client = useQueryClient();
  const projects = useQuery({
    queryKey: ['projects', 'archived'],
    queryFn: () =>
      api<{ projects: ProjectSummary[] }>('/projects?archived=true').then((r) => r.projects),
  });
  const restore = useMutation({
    mutationFn: (id: string) =>
      api(`/projects/${id}`, { method: 'PATCH', body: { archived: false } }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['projects'] }),
  });
  const error = projects.error ?? restore.error;
  if (!projects.data?.length && !error) return null;
  return (
    <details className="mt-4 rounded-panel border border-border bg-surface p-4">
      <summary className="min-h-6 cursor-pointer font-medium">
        {t('archived.title', { total: projects.data?.length ?? 0 })}
      </summary>
      <ul className="mt-3 flex flex-col gap-2">
        {projects.data?.map((project) => (
          <li key={project.id} className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 break-words">{project.name}</span>
            <Button
              variant="secondary"
              disabled={restore.isPending}
              aria-label={t('archived.restoreNamed', { name: project.name })}
              onClick={() => restore.mutate(project.id)}
            >
              {t('danger.restore')}
            </Button>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-danger">
          {errorText(t, error)}
        </p>
      )}
    </details>
  );
}
