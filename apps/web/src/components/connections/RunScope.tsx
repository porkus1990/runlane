import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PublicConnection } from '@runlane/shared';
import { projectsQuery } from '../../board/api.ts';
import { Button } from '../Button.tsx';
import { api, errorText } from '../../lib/api.ts';

type Mode = 'default' | 'all' | 'none' | 'projects';

function readMode(config: Record<string, unknown>): Mode {
  const use = config['use_for_runs'];
  return use === 'all' || use === 'none' || use === 'projects' ? use : 'default';
}

/** Which runners may receive the secret of a connection (HW-3); the server enforces it. */
export function RunScope({
  connection,
  onSaved,
}: {
  connection: PublicConnection;
  onSaved: () => unknown;
}) {
  const { t } = useTranslation('connections');
  const projects = useQuery(projectsQuery);
  const [mode, setMode] = useState<Mode>(readMode(connection.config));
  const stored = connection.config['run_projects'];
  const [selected, setSelected] = useState<string[]>(
    Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [],
  );
  const save = useMutation({
    mutationFn: () => {
      const { use_for_runs: _use, run_projects: _list, ...rest } = connection.config;
      return api(`/connections/${connection.id}`, {
        method: 'PATCH',
        body: {
          config: {
            ...rest,
            ...(mode === 'default' ? {} : { use_for_runs: mode }),
            ...(mode === 'projects' ? { run_projects: selected } : {}),
          },
        },
      });
    },
    onSuccess: onSaved,
  });
  const toggle = (id: string) =>
    setSelected((list) => (list.includes(id) ? list.filter((p) => p !== id) : [...list, id]));

  return (
    <fieldset className="flex flex-col gap-2 text-sm">
      <legend className="font-medium">{t('scope.title')}</legend>
      <select
        aria-label={t('scope.title')}
        className="min-h-11 rounded-control border border-border bg-bg px-3 text-base"
        value={mode}
        onChange={(e) => setMode(e.target.value as Mode)}
      >
        {(['default', 'projects', 'all', 'none'] as const).map((each) => (
          <option key={each} value={each}>
            {t(`scope.modes.${each}`)}
          </option>
        ))}
      </select>
      {mode === 'all' && <p role="note">{t('scope.warnAll')}</p>}
      {mode === 'projects' && (
        <div className="flex flex-col gap-1">
          <p className="text-muted">{t('scope.projectsHint')}</p>
          {projects.isPending && <p>{t('scope.loading')}</p>}
          {projects.error && <p role="alert">{errorText(t, projects.error)}</p>}
          {projects.data?.length === 0 && <p>{t('scope.noProjects')}</p>}
          {projects.data?.map((project) => (
            <label key={project.id} className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                className="size-5 shrink-0"
                checked={selected.includes(project.id)}
                onChange={() => toggle(project.id)}
              />
              {project.name}
            </label>
          ))}
        </div>
      )}
      {save.error && <p role="alert">{errorText(t, save.error)}</p>}
      <div>
        <Button variant="secondary" disabled={save.isPending} onClick={() => save.mutate()}>
          {t('scope.save')}
        </Button>
      </div>
    </fieldset>
  );
}
