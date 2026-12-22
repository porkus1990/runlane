/**
 * Repositories and commands of a project. The server accepts changes of both only from the
 * logged-in owner: they decide what runs on a runner and where the code goes.
 */
import type { Project, ProjectRepo, PublicConnection } from '@werkbank/shared';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { meQuery } from '../../lib/auth.ts';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Dialog } from '../Dialog.tsx';
import { Field } from '../Field.tsx';
import { Select } from '../Select.tsx';

const PROVIDERS = ['github', 'gitea', 'gitlab', 'local'] as const;

function Commands({ project }: { project: Project }) {
  const { t } = useTranslation('project');
  const client = useQueryClient();
  const [independent, setIndependent] = useState(!!project.defaults.independent_approval);
  const [requireChecks, setRequireChecks] = useState(project.defaults.require_pr_checks !== false);
  const [setup, setSetup] = useState(project.defaults.setup_command ?? '');
  const [test, setTest] = useState(project.defaults.test_command ?? '');
  const save = useMutation({
    mutationFn: () => {
      const { setup_command: _setup, test_command: _test, ...rest } = project.defaults;
      const defaults = {
        ...rest,
        require_pr_checks: requireChecks,
        independent_approval: independent,
        ...(setup.trim() ? { setup_command: setup.trim() } : {}),
        ...(test.trim() ? { test_command: test.trim() } : {}),
      };
      return api(`/projects/${project.id}`, { method: 'PATCH', body: { defaults } });
    },
    onSuccess: () => client.invalidateQueries({ queryKey: ['board'] }),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <h3 className="font-semibold">{t('commands')}</h3>
      <p className="text-sm text-muted">{t('commandsHint')}</p>
      <Field label={t('setupCommand')} value={setup} onChange={(e) => setSetup(e.target.value)} />
      <Field label={t('testCommand')} value={test} onChange={(e) => setTest(e.target.value)} />
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-1"
          checked={requireChecks}
          onChange={(e) => setRequireChecks(e.target.checked)}
        />
        {t('requireChecks')}
      </label>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-1"
          checked={independent}
          onChange={(e) => setIndependent(e.target.checked)}
        />
        {t('independent')}
      </label>
      <Button type="submit" variant="secondary" disabled={save.isPending}>
        {t('saveCommands')}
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

const EMPTY = { owner: '', name: '', default_branch: 'main', connection_id: '', local_path: '' };

function refreshRepositories(client: QueryClient) {
  return Promise.all(
    ['board', 'projects', 'runs'].map((key) => client.invalidateQueries({ queryKey: [key] })),
  );
}

export function useLinkRepository(projectId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (
      body: Pick<
        ProjectRepo,
        'provider' | 'owner' | 'name' | 'default_branch' | 'connection_id' | 'local_path'
      >,
    ) => api(`/projects/${projectId}/repos`, { method: 'POST', body }),
    onSuccess: () => refreshRepositories(client),
  });
}

export function Repositories({
  project,
  repos,
  onLinked,
}: {
  project: Project;
  repos: ProjectRepo[];
  onLinked?: () => void;
}) {
  const { t } = useTranslation('project');
  const client = useQueryClient();
  const [provider, setProvider] = useState<(typeof PROVIDERS)[number]>('github');
  const [values, setValues] = useState(EMPTY);
  const connections = useQuery({
    queryKey: ['connections'],
    queryFn: () => api<{ connections: PublicConnection[] }>('/connections'),
  }).data?.connections.filter((c) => c.type === provider);
  const local = provider === 'local';

  const add = useLinkRepository(project.id);
  const change = useMutation({
    mutationFn: ({ id, remove }: { id: string; remove: boolean }) =>
      api(`/projects/${project.id}/repos/${id}`, {
        method: remove ? 'DELETE' : 'PATCH',
        ...(remove ? {} : { body: { primary: true } }),
      }),
    onSuccess: () => refreshRepositories(client),
  });
  const error = add.error ?? change.error;

  const field = (key: keyof typeof EMPTY, required = false) => (
    <Field
      label={t(`repo.${key}`)}
      value={values[key]}
      required={required}
      onChange={(e) => setValues({ ...values, [key]: e.target.value })}
    />
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    add.mutate(
      {
        provider,
        owner: local ? '' : values.owner.trim(),
        name: values.name.trim(),
        default_branch: values.default_branch.trim() || 'main',
        connection_id: local ? null : values.connection_id || null,
        local_path: local ? values.local_path.trim() || null : null,
      },
      {
        onSuccess: () => {
          setValues(EMPTY);
          onLinked?.();
        },
      },
    );
  };

  return (
    <section className={onLinked ? 'repo-setup' : 'flex flex-col gap-3'}>
      {!onLinked && <h3 className="font-semibold">{t('repos')}</h3>}
      {repos.length === 0 && <p className="text-sm text-muted">{t('noRepos')}</p>}
      <ul className="flex flex-col gap-2">
        {repos.map((repo) => (
          <li key={repo.id} className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-all">
              {repo.owner ? `${repo.owner}/` : ''}
              {repo.name}
            </span>
            <span className="text-sm text-muted">
              {t(`providers.${repo.provider}`)}
              {repo.primary ? `, ${t('primary')}` : ''}
            </span>
            {!repo.primary && (
              <Button
                variant="ghost"
                disabled={change.isPending}
                onClick={() => change.mutate({ id: repo.id, remove: false })}
              >
                {t('makePrimary')}
              </Button>
            )}
            <Button
              variant="ghost"
              className="ml-auto"
              disabled={change.isPending}
              onClick={() => change.mutate({ id: repo.id, remove: true })}
            >
              {t('unlink')}
            </Button>
          </li>
        ))}
      </ul>
      <form onSubmit={submit} className={onLinked ? 'connector-form' : 'flex flex-col gap-3'}>
        <Select
          label={t('repo.provider')}
          value={provider}
          onChange={(e) => {
            setProvider(e.target.value as (typeof PROVIDERS)[number]);
            setValues({ ...values, connection_id: '' });
          }}
        >
          {PROVIDERS.map((value) => (
            <option key={value} value={value}>
              {t(`providers.${value}`)}
            </option>
          ))}
        </Select>
        {!local && field('owner', true)}
        {field('name', true)}
        {field('default_branch')}
        {local ? (
          field('local_path', true)
        ) : (
          <Select
            label={t('repo.connection_id')}
            value={values.connection_id}
            onChange={(e) => setValues({ ...values, connection_id: e.target.value })}
          >
            <option value="">{t('onlyConnection')}</option>
            {connections?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        )}
        {onLinked ? (
          <button type="submit" className="btn primary submit" disabled={add.isPending}>
            {t('link')}
          </button>
        ) : (
          <Button type="submit" variant="secondary" disabled={add.isPending}>
            {t('link')}
          </Button>
        )}
      </form>
      {error && (
        <p role="alert" className="text-danger">
          {errorText(t, error)}
        </p>
      )}
    </section>
  );
}

export function ProjectSettings({ project, repos }: { project: Project; repos: ProjectRepo[] }) {
  const { t } = useTranslation('project');
  const [open, setOpen] = useState(false);
  const owner = useQuery(meQuery).data?.role === 'owner';
  if (!owner) return null;
  return (
    <>
      <Button variant="ghost" className="shrink-0" onClick={() => setOpen(true)}>
        {t('button')}
      </Button>
      {open && (
        <Dialog title={t('title')} onClose={() => setOpen(false)}>
          <Repositories project={project} repos={repos} />
          <Commands project={project} />
        </Dialog>
      )}
    </>
  );
}
