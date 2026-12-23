/**
 * Upper bounds for what developers may set on a card (HS-5). Lead and owner see this form; the
 * server enforces the bounds and only lets lead and owner write them (`PUT /api/projects/:id/limits`).
 */
import type { Project, ProjectLimits } from '@runlane/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Dialog } from '../Dialog.tsx';
import { toList } from '../card/values.ts';
import { Field } from '../Field.tsx';

const LISTS = [
  'allowed_executors',
  'allowed_models',
  'allowed_tools',
  'allowed_runner_labels',
] as const;

/** Four-eyes switch (HS-12); saves on its own because it has its own route. */
function FourEyes({ project }: { project: Project }) {
  const { t } = useTranslation('project');
  const client = useQueryClient();
  const save = useMutation({
    mutationFn: (enabled: boolean) =>
      api(`/projects/${project.id}/four-eyes`, { method: 'PUT', body: { enabled } }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['board'] }),
  });
  return (
    <div className="flex flex-col gap-1">
      <label className="flex min-h-11 items-center gap-2">
        <input
          type="checkbox"
          checked={project.defaults.four_eyes === true}
          disabled={save.isPending}
          onChange={(e) => save.mutate(e.target.checked)}
        />
        {t('limits.fourEyes')}
      </label>
      <p className="text-sm text-muted">{t('limits.fourEyesHelp')}</p>
      {save.error && (
        <p role="alert" className="text-danger">
          {errorText(t, save.error)}
        </p>
      )}
    </div>
  );
}

export function LimitsForm({ project }: { project: Project }) {
  const { t } = useTranslation('project');
  const client = useQueryClient();
  const stored = project.defaults.limits ?? {};
  const [cost, setCost] = useState(stored.max_cost_usd?.toString() ?? '');
  const [runtime, setRuntime] = useState(stored.max_runtime_min?.toString() ?? '');
  const [schedule, setSchedule] = useState(stored.allow_schedule !== false);
  const [lists, setLists] = useState(
    Object.fromEntries(LISTS.map((key) => [key, stored[key]?.join(', ') ?? ''])) as Record<
      (typeof LISTS)[number],
      string
    >,
  );
  const save = useMutation({
    mutationFn: () => {
      const limits: ProjectLimits = {};
      if (Number(cost) > 0) limits.max_cost_usd = Number(cost);
      if (Number(runtime) > 0) limits.max_runtime_min = Math.ceil(Number(runtime));
      if (!schedule) limits.allow_schedule = false;
      for (const key of LISTS) if (lists[key].trim() !== '') limits[key] = toList(lists[key]);
      return api(`/projects/${project.id}/limits`, { method: 'PUT', body: limits });
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ['board'] }),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <FourEyes project={project} />
      <h3 className="font-semibold">{t('limits.title')}</h3>
      <p className="text-sm text-muted">{t('limits.hint')}</p>
      <Field
        label={t('limits.maxCost')}
        type="number"
        min={0}
        step="0.01"
        value={cost}
        onChange={(e) => setCost(e.target.value)}
      />
      <Field
        label={t('limits.maxRuntime')}
        type="number"
        min={0}
        step="1"
        value={runtime}
        onChange={(e) => setRuntime(e.target.value)}
      />
      {LISTS.map((key) => (
        <Field
          key={key}
          label={t(`limits.${key}`)}
          hint={t('limits.listHint')}
          value={lists[key]}
          onChange={(e) => setLists({ ...lists, [key]: e.target.value })}
        />
      ))}
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={schedule} onChange={(e) => setSchedule(e.target.checked)} />
        {t('limits.allowSchedule')}
      </label>
      <Button type="submit" variant="secondary" disabled={save.isPending}>
        {t('limits.save')}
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

/** For leads who are not the owner: the general project settings stay closed to them. */
export function LimitsButton({ project }: { project: Project }) {
  const { t } = useTranslation('project');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" className="shrink-0" onClick={() => setOpen(true)}>
        {t('limits.button')}
      </Button>
      {open && (
        <Dialog title={t('limits.title')} onClose={() => setOpen(false)}>
          <LimitsForm project={project} />
        </Dialog>
      )}
    </>
  );
}
