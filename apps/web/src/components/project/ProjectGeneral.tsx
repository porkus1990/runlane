/** Name, description and the rules every run of the project is given. The key stays fixed. */
import type { Project } from '@runlane/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Field } from '../Field.tsx';

function TextArea({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <textarea
        id={id}
        rows={4}
        className="w-full min-w-0 rounded-control border border-border bg-bg px-3 py-2"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

export function ProjectGeneral({ project }: { project: Project }) {
  const { t } = useTranslation('project');
  const client = useQueryClient();
  const [values, setValues] = useState({
    name: project.name,
    description: project.description,
    rules: project.rules,
  });
  const save = useMutation({
    mutationFn: () => {
      // Only what was edited: a change made elsewhere meanwhile stays.
      const body = Object.fromEntries(
        Object.entries({ ...values, name: values.name.trim() }).filter(
          ([key, value]) => value !== project[key as keyof typeof values],
        ),
      );
      return api(`/projects/${project.id}`, { method: 'PATCH', body });
    },
    onSuccess: () =>
      Promise.all(
        ['board', 'projects'].map((key) => client.invalidateQueries({ queryKey: [key] })),
      ),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <h3 className="font-semibold">{t('general.title')}</h3>
      <Field
        label={t('general.name')}
        required
        maxLength={100}
        value={values.name}
        onChange={(e) => setValues({ ...values, name: e.target.value })}
      />
      <TextArea
        label={t('general.description')}
        value={values.description}
        onChange={(description) => setValues({ ...values, description })}
      />
      <TextArea
        label={t('general.rules')}
        value={values.rules}
        onChange={(rules) => setValues({ ...values, rules })}
      />
      <Button type="submit" variant="secondary" disabled={save.isPending || !values.name.trim()}>
        {t('general.save')}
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
