/** How many runs of one project may work at the same time. */
import type { Project } from '@runlane/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Field } from '../Field.tsx';

export function ProjectParallel({ project }: { project: Project }) {
  const { t } = useTranslation('project');
  const client = useQueryClient();
  const [value, setValue] = useState(String(project.defaults.max_parallel_runs ?? 1));
  const save = useMutation({
    mutationFn: () =>
      api(`/projects/${project.id}`, {
        method: 'PATCH',
        body: { defaults: { ...project.defaults, max_parallel_runs: Number(value) } },
      }),
    onSuccess: () =>
      Promise.all(
        ['board', 'projects', 'runs'].map((key) => client.invalidateQueries({ queryKey: [key] })),
      ),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <Field
        label={t('parallel.label')}
        hint={t('parallel.hint')}
        type="number"
        min={1}
        max={10}
        step={1}
        required
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <Button type="submit" variant="secondary" disabled={save.isPending}>
        {t('parallel.save')}
      </Button>
      {save.isSuccess && (
        <p role="status" className="text-sm text-success">
          {t('saved')}
        </p>
      )}
      {save.error && (
        <p role="alert" className="text-danger">
          {errorText(t, save.error)}
        </p>
      )}
    </form>
  );
}
