import { activeLanguage } from '../i18n/index.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams } from '@tanstack/react-router';
import type { Project, ProjectRepo, PublicConnection } from '@runlane/shared';
import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { projectsQuery } from '../board/api.ts';
import { slugify } from '../board/slug.ts';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { Glyph, Mark } from '../components/Glyph.tsx';
import { Select } from '../components/Select.tsx';
import { api, errorText } from '../lib/api.ts';
import { meQuery } from '../lib/auth.ts';
import connectionsSection from '../settings/connections.tsx';
import { Runners } from '../settings/runners.tsx';
import type { Candidate } from '../components/import/types.ts';
import { readProgress, writeProgress } from '../components/onboarding/progress.ts';

import { getWithLegacy } from '../lib/legacy-storage.ts';
import { Verify } from '../components/onboarding/Verify.tsx';
import '../components/onboarding/guide.css';

const STEPS = ['owner', 'choice', 'connection', 'project', 'runner', 'verify'] as const;
const STEP_ICONS = {
  owner: 'User',
  choice: 'Compass',
  connection: 'PlugZap',
  project: 'Layers',
  runner: 'Cpu',
  verify: 'ListChecks',
};
type Mode = 'local' | 'github';
const modeKey = (id: string) => 'runlane.onboarding.mode.' + id;
const legacyModeKey = (id: string) => 'werkbank.onboarding.mode.' + id;
function readMode(id: string): Mode {
  try {
    return getWithLegacy(localStorage, modeKey(id), legacyModeKey(id)) === 'local'
      ? 'local'
      : 'github';
  } catch {
    return 'github';
  }
}

/** Own query keys: the settings sections cache the same endpoints in their own shape. */
function useConnections() {
  return useQuery({
    queryKey: ['connections', 'welcome'],
    queryFn: () =>
      api<{ connections: PublicConnection[] }>('/connections').then((r) => r.connections),
  });
}

const GIT_TYPES = ['github', 'gitea', 'gitlab'];

function Owner() {
  const { t } = useTranslation('onboarding');
  const me = useQuery(meQuery);
  return (
    <>
      {me.data && (
        <p className="guide-account">
          <Glyph name="CircleCheck" size={17} />
          {t('owner.done', { name: me.data.name, email: me.data.email })}
        </p>
      )}
      <p className="text-muted">{t('owner.text')}</p>
    </>
  );
}

function Connection() {
  const { t } = useTranslation('onboarding');
  const Section = connectionsSection.component;
  return (
    <>
      <p className="text-muted">{t('connection.text')}</p>
      <p className="flex flex-wrap gap-x-4">
        <Link to="/help/github" className="text-accent underline">
          {t('connection.help')}
        </Link>
        <Link to="/help/codex" className="text-accent underline">
          {t('connection.helpCodex')}
        </Link>
        <Link to="/help/claude" className="text-accent underline">
          {t('connection.helpClaude')}
        </Link>
      </p>
      <Section />
    </>
  );
}

function Runner({ project }: { project?: Project }) {
  const { t } = useTranslation('onboarding');
  return (
    <>
      <p className="text-muted">{t('runner.text')}</p>
      <Link to="/help/runner" className="text-accent underline">
        {t('runner.help')}
      </Link>
      {!project && (
        <Link to="/welcome/project" className="text-accent underline">
          {t('runner.chooseProject')}
        </Link>
      )}
      <Runners projectId={project?.id} />
    </>
  );
}

interface NewProject {
  name: string;
  slug: string;
  connection: PublicConnection | undefined;
  repository: string;
  branch: string;
  mode: Mode;
}

function FirstProject({
  mode,
  existing,
  accountId,
}: {
  mode: Mode;
  existing?: Project;
  accountId: string;
}) {
  const { t } = useTranslation('onboarding');
  const navigate = useNavigate();
  const client = useQueryClient();
  const connections = useConnections().data?.filter((c) => GIT_TYPES.includes(c.type)) ?? [];
  const [name, setName] = useState('');
  /** Follows the name until it is edited by hand. */
  const [ownSlug, setOwnSlug] = useState<string | null>(null);
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const [repository, setRepository] = useState('');
  const [branch, setBranch] = useState('main');
  /** Set once the project exists, so that a rejected repository can be corrected and sent again. */
  const [newProject, setCreated] = useState<Project>();
  const created = newProject ?? existing;
  const inFlight = useRef(false);
  const slug = ownSlug ?? slugify(name);
  const connection = connections.find((c) => c.id === connectionId) ?? connections[0];
  const listed = useQuery({
    queryKey: ['import-repos', connection?.id ?? ''],
    queryFn: () =>
      api<{ repos: Candidate[] }>(
        `/import/repos?connection_id=${encodeURIComponent(connection?.id ?? '')}`,
      ),
    enabled: false,
  });
  const linked = useQuery({ ...projectReposQuery(created?.id ?? ''), enabled: !!created });
  const selectRepo = (value: string) => {
    const found = listed.data?.repos.find(({ repo }) => repo.key === value)?.repo;
    if (!found || found.provider !== 'github') return;
    setRepository(`${found.owner}/${found.name}`);
    setBranch(found.default_branch);
  };

  const create = useMutation({
    mutationFn: async (input: NewProject) => {
      let project = created;
      if (!project) {
        const answer = await api<{ project: Project }>('/projects', {
          method: 'POST',
          body: { slug: input.slug, name: input.name, locale: activeLanguage() },
        });
        project = answer.project;
        setCreated(project);
        if (accountId) writeProgress(`project.${accountId}`, project.slug);
        void navigate({ to: '/welcome/project', search: { project: project.slug }, replace: true });
        void client.invalidateQueries({ queryKey: projectsQuery.queryKey });
      }
      if (input.mode === 'local' && input.repository) {
        await api(`/projects/${project.id}/repos`, {
          method: 'POST',
          body: {
            provider: 'local',
            name: project.slug,
            local_path: input.repository,
            default_branch: input.branch,
          },
        });
      }
      if (input.mode === 'github' && input.repository && input.connection) {
        const split = input.repository.lastIndexOf('/');
        await api(`/projects/${project.id}/repos`, {
          method: 'POST',
          body: {
            provider: input.connection.type,
            connection_id: input.connection.id,
            owner: input.repository.slice(0, Math.max(split, 0)),
            name: input.repository.slice(split + 1),
            default_branch: input.branch,
          },
        });
      }
      return project;
    },
    onSuccess: async (project) => {
      if (accountId) writeProgress(`project.${accountId}`, project.slug);
      const { queryKey } = projectReposQuery(project.id);
      // A first request sent before the repository was linked would otherwise win with an empty list.
      await client.cancelQueries({ queryKey });
      void client.invalidateQueries({ queryKey });
      void navigate({ to: '/welcome/runner', search: { project: project.slug } });
    },
    onSettled: () => {
      inFlight.current = false;
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    create.mutate({
      mode,
      name: name.trim(),
      slug,
      connection,
      repository: repository.trim(),
      branch: branch.trim() || 'main',
    });
  };

  return (
    <>
      <p className="text-muted">{t('project.text')}</p>
      {linked.data?.length ? (
        <p>{t('verify.repoLinked')}</p>
      ) : linked.error ? (
        <p role="alert">{errorText(t, linked.error)}</p>
      ) : null}
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field
          label={t('project.name')}
          value={created?.name ?? name}
          onChange={(e) => setName(e.target.value)}
          disabled={!!created}
          maxLength={100}
          required
        />
        <Field
          label={t('project.slug')}
          hint={t('project.slugHint')}
          value={created?.slug ?? slug}
          onChange={(e) => setOwnSlug(e.target.value.toLowerCase())}
          disabled={!!created}
          pattern="[a-z][a-z0-9\-]*"
          maxLength={40}
          required
        />
        {linked.data?.length ? null : mode === 'local' ? (
          <Field
            label={t('project.localPath')}
            hint={t('project.localHint')}
            value={repository}
            onChange={(e) => setRepository(e.target.value)}
          />
        ) : connection ? (
          <>
            <Select
              label={t('project.connection')}
              value={connection.id}
              onChange={(e) => {
                setConnectionId(e.target.value);
                setRepository('');
                setBranch('main');
              }}
            >
              {connections.map((each) => (
                <option key={each.id} value={each.id}>
                  {each.name}
                </option>
              ))}
            </Select>
            {connection.type === 'github' && (
              <>
                <Button
                  variant="secondary"
                  className="self-start"
                  disabled={listed.isFetching}
                  onClick={() => void listed.refetch()}
                >
                  {t(listed.isFetching ? 'common:loading' : 'project.listRepositories')}
                </Button>
                {listed.error && <p role="alert">{errorText(t, listed.error)}</p>}
                {listed.data && (
                  <Select
                    label={t('project.availableRepositories')}
                    value={
                      listed.data.repos.find(
                        ({ repo }) =>
                          repo.provider === 'github' && `${repo.owner}/${repo.name}` === repository,
                      )?.repo.key ?? ''
                    }
                    onChange={(event) => selectRepo(event.target.value)}
                  >
                    <option value="">{t('project.chooseRepository')}</option>
                    {listed.data.repos
                      .filter(({ archived }) => !archived)
                      .map(
                        ({ repo }) =>
                          repo.provider === 'github' && (
                            <option key={repo.key} value={repo.key}>
                              {repo.owner}/{repo.name}
                            </option>
                          ),
                      )}
                  </Select>
                )}
              </>
            )}
            <Field
              label={t('project.repository')}
              hint={t('project.repositoryHint')}
              value={repository}
              onChange={(e) => setRepository(e.target.value)}
              pattern="[A-Za-z0-9._\-]+(/[A-Za-z0-9._\-]+)+"
            />
          </>
        ) : (
          <p className="text-muted">{t('project.noConnection')}</p>
        )}
        {!linked.data?.length && (mode === 'local' || connection) && (
          <Field
            label={t('project.branch')}
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
          />
        )}
        {create.error && (
          <p role="alert" className="text-danger">
            {errorText(t, create.error)}
          </p>
        )}
        <Button
          type="submit"
          className="self-start"
          disabled={create.isPending || (!!created && linked.isPending)}
        >
          {t(!created ? 'project.submit' : linked.data?.length ? 'next' : 'project.link')}
        </Button>
      </form>
    </>
  );
}

const projectReposQuery = (id: string) => ({
  queryKey: ['setup-project-repos', id],
  queryFn: () =>
    api<{ repos: ProjectRepo[] }>(`/projects/${encodeURIComponent(id)}/repos`).then(
      (result) => result.repos,
    ),
});

function Verification({
  project,
  accountId,
  owner,
}: {
  project?: Project;
  accountId: string;
  owner: boolean;
}) {
  const { t } = useTranslation('onboarding');
  const repos = useQuery({ ...projectReposQuery(project?.id ?? ''), enabled: !!project });
  const connections = useConnections();
  const repo = repos.data?.find((item) => item.primary) ?? repos.data?.[0];
  const checked = connections.data?.some(
    (item) => item.id === repo?.connection_id && item.status === 'ok',
  );
  return (
    <>
      {repos.error && <p role="alert">{errorText(t, repos.error)}</p>}
      {project && repos.isPending ? (
        <p role="status">{t('common:loading')}</p>
      ) : (
        <p>{t(repo ? 'verify.repoLinked' : 'verify.repoMissing')}</p>
      )}
      {repo && (
        <p className="text-sm text-muted">
          {t(
            repo.provider === 'local'
              ? 'verify.localAccess'
              : checked
                ? 'verify.githubChecked'
                : 'verify.githubUnchecked',
          )}
        </p>
      )}
      {project && !repo && repos.isSuccess && (
        <Link
          to="/welcome/project"
          search={{ project: project.slug }}
          className="text-accent underline"
        >
          {t('project.link')}
        </Link>
      )}
      <Verify
        key={project?.id ?? ''}
        projectSlug={project?.slug ?? ''}
        projectId={project?.id ?? ''}
        userId={owner ? accountId : ''}
        repoLinked={!!repo}
      />
    </>
  );
}

function Welcome() {
  const { t } = useTranslation('onboarding');
  const { step: param } = useParams({ strict: false }) as { step?: string };
  const navigate = useNavigate();
  const me = useQuery(meQuery);
  const [selectedMode, setMode] = useState<Mode | null>(null);
  const accountId = me.data?.id ?? '';
  const mode = selectedMode ?? readMode(accountId);
  const projects = useQuery(projectsQuery);
  const search = useLocation({ select: (location) => location.searchStr });
  const requested = new URLSearchParams(search).get('project') ?? '';
  const existing = projects.data?.find((project) => project.slug === requested);
  const last = readProgress(`project.${accountId}`, '');
  const step = STEPS.find((each) => each === param) ?? 'owner';
  const project =
    existing ?? projects.data?.find((item) => item.slug === last) ?? projects.data?.[0];
  const searchProject = requested || project?.slug;
  const carriedSearch = searchProject ? { project: searchProject } : {};
  const active = STEPS.filter(
    (s) => s !== 'connection' || mode === 'github' || param === 'connection',
  );
  const index = active.indexOf(step);
  const next = active[index + 1];
  const hasConnection = !!useConnections().data?.length;
  const done =
    step === 'owner' ||
    (step === 'connection' && hasConnection) ||
    (step === 'runner' && !!project);
  const choose = (value: Mode) => {
    setMode(value);
    if (me.data) {
      try {
        localStorage.setItem(modeKey(me.data.id), value);
      } catch {
        /* Optional preference. */
      }
    }
    void navigate({ to: value === 'github' ? '/welcome/connection' : '/welcome/project' });
  };

  return (
    <div className="guide-page">
      <div className="guide-heading">
        <h1>{t('title')}</h1>
        <Link to="/" className="guide-back">
          <Glyph name="ArrowLeft" size={15} />
          {t('leave')}
        </Link>
      </div>
      <nav aria-label={t('steps')}>
        <ol className="guide-steps">
          {active.map((each, i) => (
            <li key={each}>
              <Link
                to={`/welcome/${each}`}
                search={
                  each === 'project'
                    ? step === 'project' && requested
                      ? { project: requested }
                      : {}
                    : carriedSearch
                }
                aria-current={each === step ? 'step' : undefined}
                className="guide-step"
              >
                <span>{i + 1}</span> {t(`${each}.title`)}
              </Link>
            </li>
          ))}
        </ol>
      </nav>
      <section className="guide-panel ws-panel">
        <h2>
          <Glyph name={STEP_ICONS[step]} size={20} />
          {t(`${step}.title`)}
        </h2>
        {step === 'owner' && <Owner />}
        {step === 'connection' && <Connection />}
        {step === 'project' && (!requested || !projects.isPending) && (
          <FirstProject mode={mode} existing={existing} accountId={accountId} />
        )}
        {(step === 'runner' || step === 'verify') && (
          <>
            {projects.error && <p role="alert">{errorText(t, projects.error)}</p>}
            <Select
              label={t('verify.project')}
              value={project?.slug ?? ''}
              onChange={(event) => {
                if (accountId) writeProgress(`project.${accountId}`, event.target.value);
                void navigate({
                  to: `/welcome/${step}`,
                  search: { project: event.target.value },
                  replace: true,
                });
              }}
            >
              {!project && <option value="">{t('verify.noProject')}</option>}
              {projects.data?.map((item) => (
                <option key={item.id} value={item.slug}>
                  {item.name}
                </option>
              ))}
            </Select>
          </>
        )}
        {step === 'runner' && <Runner key={project?.id ?? ''} project={project} />}
        {step === 'verify' && (
          <Verification project={project} accountId={accountId} owner={me.data?.role === 'owner'} />
        )}
        {step === 'choice' && (
          <div className="guide-options">
            <Link to="/demo">
              <Glyph name="Play" />
              {t('choice.demo')}
              <Glyph name="ChevronRight" size={16} />
            </Link>
            <Button variant="secondary" onClick={() => choose('local')}>
              <Glyph name="Laptop" />
              {t('choice.local')}
              <Glyph name="ChevronRight" size={16} />
            </Button>
            <Button variant="secondary" onClick={() => choose('github')}>
              <Mark name="github" color="currentColor" size={18} />
              GitHub
              <Glyph name="ChevronRight" size={16} />
            </Button>
          </div>
        )}
        <div className="guide-footer">
          {next ? (
            <Link
              to={`/welcome/${next}`}
              search={next === 'project' ? {} : carriedSearch}
              className={done ? 'guide-link primary' : 'guide-link'}
            >
              {t(done ? 'next' : 'skip')}
              <Glyph name="ArrowRight" size={15} />
            </Link>
          ) : (
            <Link to="/" className="guide-link">
              {t('skip')}
              <Glyph name="ArrowRight" size={15} />
            </Link>
          )}
        </div>
      </section>
    </div>
  );
}

export default Welcome;
