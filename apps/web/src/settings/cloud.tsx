import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';
import { Button } from '../components/Button.tsx';
import { Select } from '../components/Select.tsx';
import { api, errorText } from '../lib/api.ts';

interface CloudState {
  enabled: boolean;
  workflow_path: string;
  workflow: string;
}

interface Check {
  repo: string;
  branch: string;
  workflow: boolean;
  protection: 'protected' | 'unprotected' | 'unknown';
}

const queryKey = ['cloud'];
const STEPS = ['secret', 'token', 'workflow', 'protection', 'card'] as const;

function Cloud() {
  const { t } = useTranslation('cloud');
  const client = useQueryClient();
  const [project, setProject] = useState('');
  const state = useQuery({ queryKey, queryFn: () => api<CloudState>('/cloud') });
  const projects = useQuery({
    queryKey: ['cloud', 'projects'],
    queryFn: () => api<{ projects: { slug: string; name: string }[] }>('/projects'),
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) =>
      api<CloudState>('/cloud', { method: 'PUT', body: { enabled } }),
    onSuccess: (data) => client.setQueryData(queryKey, data),
  });
  const check = useMutation({
    mutationFn: () => api<Check>('/cloud/check', { method: 'POST', body: { project } }),
  });
  const copy = useMutation({
    mutationFn: () => navigator.clipboard.writeText(state.data?.workflow ?? ''),
  });
  if (!state.data) return null;
  const error = toggle.error ?? check.error;

  return (
    <div className="flex flex-col gap-4">
      <p>{t('intro')}</p>
      <p className="text-sm">{t('costs')}</p>
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          className="size-5"
          checked={state.data.enabled}
          disabled={toggle.isPending}
          onChange={(e) => toggle.mutate(e.target.checked)}
        />
        {t('enable')}
      </label>

      <ol className="list-decimal pl-5">
        {STEPS.map((step) => (
          <li key={step}>{t(`steps.${step}`, { path: state.data.workflow_path })}</li>
        ))}
      </ol>

      <details>
        <summary className="min-h-11 cursor-pointer content-center">{t('workflow')}</summary>
        <div className="flex flex-col items-start gap-2">
          <Button variant="secondary" onClick={() => copy.mutate()}>
            {copy.isSuccess ? t('copied') : t('copy')}
          </Button>
          <pre className="max-h-96 w-full overflow-auto rounded-control border border-border bg-surface-2 p-3 text-xs">
            {state.data.workflow}
          </pre>
        </div>
      </details>

      <div className="flex flex-wrap items-end gap-2">
        <Select
          label={t('check.project')}
          value={project}
          onChange={(e) => {
            setProject(e.target.value);
            check.reset();
          }}
        >
          <option value="">{t('check.choose')}</option>
          {projects.data?.projects.map((p) => (
            <option key={p.slug} value={p.slug}>
              {p.name}
            </option>
          ))}
        </Select>
        <Button
          variant="secondary"
          disabled={!project || check.isPending}
          onClick={() => check.mutate()}
        >
          {t('check.run')}
        </Button>
      </div>
      {check.data && (
        <ul className="list-disc pl-5" role="status">
          <li>
            {t(check.data.workflow ? 'check.workflowFound' : 'check.workflowMissing', {
              repo: check.data.repo,
            })}
          </li>
          <li>{t(`check.${check.data.protection}`, { branch: check.data.branch })}</li>
        </ul>
      )}
      {error && <p role="alert">{errorText(t, error)}</p>}
    </div>
  );
}

export default defineSection({ titleKey: 'cloud:title', order: 45, component: Cloud });
