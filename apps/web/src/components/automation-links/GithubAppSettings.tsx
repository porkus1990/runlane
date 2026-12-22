import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ProjectRepo } from '@werkbank/shared';
import type { ApiCard, ProjectSummary } from '../../board/types.ts';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Field } from '../Field.tsx';
import { Select } from '../Select.tsx';

interface AppRepository {
  id: number;
  owner: string;
  name: string;
  archived: boolean;
  private: boolean;
}

interface AppInstallation {
  id: string;
  app_slug: string;
  account: string;
  permissions: Record<string, string>;
  repositories: AppRepository[];
  allowed: number[];
}

const appKey = ['github-apps'];
const repositoryName = (repo: AppRepository) => `${repo.owner}/${repo.name}`;

function Installer() {
  const { t } = useTranslation('automation-links');
  const client = useQueryClient();
  const privateKeyId = useId();
  const [slug, setSlug] = useState('');
  const [appId, setAppId] = useState('');
  const [installId, setInstallId] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const connect = useMutation({
    mutationFn: () =>
      api('/github-apps', {
        method: 'POST',
        body: {
          app_id: Number(appId),
          installation_id: Number(installId),
          private_key: privateKey,
        },
      }),
    onSettled: () => setPrivateKey(''),
    onSuccess: () => {
      setAppId('');
      setInstallId('');
      void client.invalidateQueries({ queryKey: appKey });
    },
  });
  const installUrl = /^[a-zA-Z0-9-]+$/.test(slug)
    ? `https://github.com/apps/${slug}/installations/new`
    : null;
  return (
    <details className="space-y-3">
      <summary className="cursor-pointer font-medium">{t('github.add')}</summary>
      <p className="text-sm text-muted">{t('github.installHelp')}</p>
      <Field
        label={t('github.slug')}
        hint={t('github.slugHelp')}
        value={slug}
        onChange={(e) => setSlug(e.target.value.trim())}
      />
      {installUrl && (
        <a className="inline-block underline" href={installUrl} target="_blank" rel="noreferrer">
          {t('github.install')}
        </a>
      )}
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          connect.mutate();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label={t('github.appId')}
            required
            pattern="[0-9]+"
            inputMode="numeric"
            value={appId}
            onChange={(e) => setAppId(e.target.value)}
          />
          <Field
            label={t('github.installationId')}
            required
            pattern="[0-9]+"
            inputMode="numeric"
            value={installId}
            onChange={(e) => setInstallId(e.target.value)}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={privateKeyId} className="text-sm font-medium">
            {t('github.privateKey')}
          </label>
          <textarea
            id={privateKeyId}
            className="rounded-control border border-border bg-bg p-2"
            autoComplete="off"
            spellCheck={false}
            required
            rows={3}
            value={privateKey}
            onChange={(e) => setPrivateKey(e.target.value)}
          />
        </div>
        {connect.error && <p role="alert">{errorText(t, connect.error)}</p>}
        <Button type="submit" disabled={connect.isPending}>
          {t('github.connect')}
        </Button>
      </form>
    </details>
  );
}

function IssueImport({
  installation,
  repo,
  project,
}: {
  installation: AppInstallation;
  repo: AppRepository;
  project: ProjectSummary;
}) {
  const { t } = useTranslation('automation-links');
  const client = useQueryClient();
  const [issue, setIssue] = useState('');
  const target = { repository_id: repo.id, project_id: project.id };
  const path = `/github-apps/${installation.id}/issues`;
  const issues = useQuery({
    queryKey: [...appKey, 'issues', installation.id, repo.id, project.id],
    queryFn: () =>
      api<{ issues: { number: number; title: string }[] }>(
        `${path}?${new URLSearchParams({ repository_id: String(repo.id), project_id: project.id })}`,
      ),
    retry: false,
  });
  const load = useMutation({
    mutationFn: () =>
      api<{ card: ApiCard }>(path, {
        method: 'POST',
        body: { ...target, issue_number: Number(issue) },
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['board', project.slug] });
      void client.invalidateQueries({ queryKey: ['projects'] });
    },
  });
  return (
    <>
      {issues.error && <p role="alert">{errorText(t, issues.error)}</p>}
      {issues.isPending && <p role="status">{t('common:loading')}</p>}
      {issues.data?.issues.length === 0 && (
        <p className="text-sm text-muted">{t('github.noIssues')}</p>
      )}
      {!!issues.data?.issues.length && (
        <div className="space-y-2">
          <Select
            label={t('github.issue')}
            value={issue}
            onChange={(e) => {
              setIssue(e.target.value);
              load.reset();
            }}
          >
            <option value="">{t('github.chooseIssue')}</option>
            {issues.data.issues.map((row) => (
              <option key={row.number} value={row.number}>
                #{row.number} {row.title}
              </option>
            ))}
          </Select>
          <Button
            variant="secondary"
            disabled={!issue || load.isPending}
            onClick={() => load.mutate()}
          >
            {t('github.import')}
          </Button>
          {load.error && <p role="alert">{errorText(t, load.error)}</p>}
          {load.data && (
            <p role="status">
              <a
                className="underline"
                href={`/tasks/${encodeURIComponent(project.slug)}/${encodeURIComponent(load.data.card.ref)}?edit=true`}
              >
                {t('github.card', { ref: load.data.card.ref })}
              </a>
            </p>
          )}
        </div>
      )}
    </>
  );
}

function BindRepository({
  installation,
  repo,
  projects,
}: {
  installation: AppInstallation;
  repo: AppRepository;
  projects: ProjectSummary[];
}) {
  const { t } = useTranslation('automation-links');
  const client = useQueryClient();
  const [projectId, setProjectId] = useState('');
  const project = projects.find(({ id }) => id === projectId);
  const projectRepos = useQuery({
    queryKey: ['project-repos', projectId],
    enabled: !!project,
    queryFn: () => api<{ repos: ProjectRepo[] }>(`/projects/${projectId}/repos`),
  });
  const bound = projectRepos.data?.repos.some(
    (candidate) =>
      candidate.connection_id === installation.id &&
      `${candidate.owner}/${candidate.name}`.toLowerCase() === repositoryName(repo).toLowerCase(),
  );
  const bind = useMutation({
    mutationFn: () =>
      api(`/github-apps/${installation.id}/bind`, {
        method: 'POST',
        body: { repository_id: repo.id, project_id: projectId },
      }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['project-repos', projectId] });
      void client.invalidateQueries({ queryKey: ['board', project?.slug] });
    },
  });
  return (
    <div className="space-y-2 py-2">
      <Select
        label={t('project')}
        value={projectId}
        onChange={(e) => {
          setProjectId(e.target.value);
          bind.reset();
        }}
      >
        <option value="">{t('chooseProject')}</option>
        {projects.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </Select>
      {projectRepos.error && <p role="alert">{errorText(t, projectRepos.error)}</p>}
      {project && !!projectRepos.data && !bound && (
        <Button variant="secondary" disabled={bind.isPending} onClick={() => bind.mutate()}>
          {t('github.bind')}
        </Button>
      )}
      {bind.error && <p role="alert">{errorText(t, bind.error)}</p>}
      {project && bound && (
        <IssueImport key={project.id} installation={installation} repo={repo} project={project} />
      )}
    </div>
  );
}

function Installation({
  installation,
  projects,
}: {
  installation: AppInstallation;
  projects: ProjectSummary[];
}) {
  const { t } = useTranslation('automation-links');
  const client = useQueryClient();
  const refresh = useMutation({
    mutationFn: () => api(`/github-apps/${installation.id}/refresh`, { method: 'POST' }),
    onSuccess: () => client.invalidateQueries({ queryKey: appKey }),
  });
  const select = useMutation({
    mutationFn: ({ repository_id, allowed }: { repository_id: number; allowed: boolean }) =>
      api(`/github-apps/${installation.id}/repositories`, {
        method: 'PUT',
        body: { repository_id, allowed },
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: appKey }),
  });
  return (
    <article className="space-y-3 rounded-panel border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="break-all font-medium">
          {installation.app_slug} · {installation.account}
        </h4>
        <Button
          variant="secondary"
          disabled={refresh.isPending || select.isPending}
          onClick={() => refresh.mutate()}
        >
          {t('github.refresh')}
        </Button>
      </div>
      <details>
        <summary className="cursor-pointer text-sm font-medium">{t('github.permissions')}</summary>
        <p className="my-2 text-sm text-muted">{t('github.permissionHelp')}</p>
        <ul className="space-y-1 text-sm">
          {Object.entries(installation.permissions)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([name, level]) => (
              <li key={name}>
                <code>{name}</code> · {t(`github.levels.${level}`, { defaultValue: level })}
              </li>
            ))}
        </ul>
      </details>
      {(refresh.error || select.error) && (
        <p role="alert">{errorText(t, refresh.error ?? select.error)}</p>
      )}
      {installation.repositories.length === 0 && (
        <p className="text-sm text-muted">{t('github.noRepos')}</p>
      )}
      <ul className="divide-y divide-border">
        {installation.repositories.map((repo) => {
          const allowed = installation.allowed.includes(repo.id);
          return (
            <li key={repo.id} className="space-y-2 py-2">
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-5 shrink-0"
                  checked={allowed}
                  disabled={repo.archived || select.isPending || refresh.isPending}
                  onChange={(e) =>
                    select.mutate({ repository_id: repo.id, allowed: e.target.checked })
                  }
                />
                <span className="break-all">
                  {repositoryName(repo)} ·{' '}
                  {t(
                    repo.archived
                      ? 'github.archived'
                      : repo.private
                        ? 'github.private'
                        : 'github.public',
                  )}
                </span>
              </label>
              {allowed && (
                <details>
                  <summary className="cursor-pointer text-sm">{t('github.useRepo')}</summary>
                  <BindRepository installation={installation} repo={repo} projects={projects} />
                </details>
              )}
            </li>
          );
        })}
      </ul>
    </article>
  );
}

export function GithubAppSettings({ projects }: { projects: ProjectSummary[] }) {
  const { t } = useTranslation('automation-links');
  const installations = useQuery({
    queryKey: appKey,
    queryFn: () => api<{ installations: AppInstallation[] }>('/github-apps'),
  });
  return (
    <section className="space-y-3">
      <h3 className="font-semibold">{t('github.title')}</h3>
      <p className="text-sm text-muted">{t('github.help')}</p>
      {installations.error && <p role="alert">{errorText(t, installations.error)}</p>}
      {installations.data?.installations.map((installation) => (
        <Installation key={installation.id} installation={installation} projects={projects} />
      ))}
      <Installer />
    </section>
  );
}
