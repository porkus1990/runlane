/**
 * Setup assistant for the first start (AP 6.5): owner, connection, runner, first project. The owner
 * is created on `/setup` before it; every other step can be skipped. It can be reopened any time.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import type { Project, PublicConnection } from '@werkbank/shared';
import { useState, type ComponentType, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { defineRoute } from '../app/route.ts';
import { boardQuery, projectsQuery } from '../board/api.ts';
import { slugify } from '../board/slug.ts';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { Panel } from '../components/Panel.tsx';
import { Select } from '../components/Select.tsx';
import { api, errorText } from '../lib/api.ts';
import { meQuery } from '../lib/auth.ts';
import connectionsSection from '../settings/connections.tsx';
import runnersSection from '../settings/runners.tsx';

import { Verify } from '../components/onboarding/Verify.tsx';

const STEPS = ['owner', 'choice', 'connection', 'runner', 'project', 'verify'] as const;
type Mode = 'local' | 'github';
const modeKey = (id: string) => 'werkbank.onboarding.mode.' + id;
function readMode(id: string): Mode {
  try {
    return localStorage.getItem(modeKey(id)) === 'local' ? 'local' : 'github';
  } catch {
    return 'github';
  }
}
type Step = (typeof STEPS)[number];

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
      <p>{me.data && t('owner.done', { name: me.data.name, email: me.data.email })}</p>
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

function Runner() {
  const { t } = useTranslation('onboarding');
  const Section = runnersSection.component;
  return (
    <>
      <p className="text-muted">{t('runner.text')}</p>
      <Link to="/help/runner" className="text-accent underline">
        {t('runner.help')}
      </Link>
      <Section />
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

function FirstProject({ mode }: { mode: Mode }) {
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
  const [created, setCreated] = useState<Project | null>(null);
  const slug = ownSlug ?? slugify(name);
  const connection = connections.find((c) => c.id === connectionId) ?? connections[0];

  const create = useMutation({
    mutationFn: async (input: NewProject) => {
      let project = created;
      if (!project) {
        const answer = await api<{ project: Project }>('/projects', {
          method: 'POST',
          body: { slug: input.slug, name: input.name },
        });
        project = answer.project;
        setCreated(project);
        await client.invalidateQueries({ queryKey: projectsQuery.queryKey });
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
    onSuccess: (project) =>
      void navigate({ to: '/welcome/verify', search: { project: project.slug } }),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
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
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field
          label={t('project.name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          disabled={!!created}
          maxLength={100}
          required
        />
        <Field
          label={t('project.slug')}
          hint={t('project.slugHint')}
          value={slug}
          onChange={(e) => setOwnSlug(e.target.value.toLowerCase())}
          disabled={!!created}
          pattern="[a-z][a-z0-9\-]*"
          maxLength={40}
          required
        />
        {mode === 'local' ? (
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
              onChange={(e) => setConnectionId(e.target.value)}
            >
              {connections.map((each) => (
                <option key={each.id} value={each.id}>
                  {each.name}
                </option>
              ))}
            </Select>
            <Field
              label={t('project.repository')}
              hint={t('project.repositoryHint')}
              value={repository}
              onChange={(e) => setRepository(e.target.value)}
              pattern="[A-Za-z0-9._\-]+(/[A-Za-z0-9._\-]+)+"
            />
            <Field
              label={t('project.branch')}
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
            />
          </>
        ) : (
          <p className="text-muted">{t('project.noConnection')}</p>
        )}
        {create.error && (
          <p role="alert" className="text-danger">
            {errorText(t, create.error)}
          </p>
        )}
        <Button type="submit" className="self-start" disabled={create.isPending}>
          {t(created ? 'project.retry' : 'project.submit')}
        </Button>
      </form>
    </>
  );
}

const CONTENT: Partial<Record<Step, ComponentType>> = {
  owner: Owner,
  connection: Connection,
  runner: Runner,
};

function Verification({ mode }: { mode: Mode }) {
  const { t } = useTranslation('onboarding');
  const projects = useQuery(projectsQuery);
  const requested = new URLSearchParams(location.search).get('project');
  const [selected, setSelected] = useState('');
  const slug =
    selected ||
    projects.data?.find((p) => p.slug === requested)?.slug ||
    projects.data?.[0]?.slug ||
    '';
  const board = useQuery({ ...boardQuery(slug), enabled: !!slug });
  const connections = useConnections();
  const repo = board.data?.repos.find((r) => r.provider === mode);
  const checked = connections.data?.some(
    (c) => c.type === 'github' && c.id === repo?.connection_id && c.status === 'ok',
  );
  return (
    <>
      <Select
        label={t('verify.project')}
        value={slug}
        onChange={(e) => setSelected(e.target.value)}
      >
        {!slug && <option value="">{t('verify.noProject')}</option>}
        {projects.data?.map((p) => (
          <option value={p.slug} key={p.id}>
            {p.name}
          </option>
        ))}
      </Select>
      <p>{t(repo ? 'verify.repoLinked' : 'verify.repoMissing')}</p>
      {repo && (
        <p className="text-sm text-muted">
          {t(
            mode === 'local'
              ? 'verify.localAccess'
              : checked
                ? 'verify.githubChecked'
                : 'verify.githubUnchecked',
          )}
        </p>
      )}
      {(projects.error || board.error || connections.error) && (
        <p role="alert">{errorText(t, projects.error ?? board.error ?? connections.error)}</p>
      )}
      <Verify />
    </>
  );
}

function Welcome() {
  const { t } = useTranslation('onboarding');
  const { step: param } = useParams({ strict: false }) as { step?: string };
  const navigate = useNavigate();
  const me = useQuery(meQuery);
  const [selectedMode, setMode] = useState<Mode | null>(null);
  const mode = selectedMode ?? readMode(me.data?.id ?? '');
  const active = STEPS.filter(
    (s) => s !== 'connection' || mode === 'github' || param === 'connection',
  );
  const step = STEPS.find((each) => each === param) ?? 'owner';
  const index = active.indexOf(step);
  const next = active[index + 1];
  const hasConnection = !!useConnections().data?.length;
  const done = step === 'owner' || (step === 'connection' && hasConnection);
  const Content = CONTENT[step];
  const choose = (value: Mode) => {
    setMode(value);
    if (me.data) {
      try {
        localStorage.setItem(modeKey(me.data.id), value);
      } catch {
        /* Optional preference. */
      }
    }
    void navigate({ to: value === 'github' ? '/welcome/connection' : '/welcome/runner' });
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <nav aria-label={t('steps')}>
        <ol className="flex flex-wrap gap-1">
          {active.map((each, i) => (
            <li key={each}>
              <Link
                to={`/welcome/${each}`}
                aria-current={each === step ? 'step' : undefined}
                className={`flex min-h-11 items-center rounded-control border px-3 text-sm ${
                  each === step ? 'border-accent font-medium' : 'border-border text-muted'
                }`}
              >
                {i + 1}. {t(`${each}.title`)}
              </Link>
            </li>
          ))}
        </ol>
      </nav>
      <Panel className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">{t(`${step}.title`)}</h2>
        {Content && <Content />}
        {step === 'project' && <FirstProject mode={mode} />}
        {step === 'verify' && <Verification mode={mode} />}
        {step === 'choice' && (
          <div className="flex flex-wrap gap-2">
            <Link
              className="rounded-control bg-accent px-4 py-3 font-medium text-accent-text"
              to="/demo"
            >
              {t('choice.demo')}
            </Link>
            <Button variant="secondary" onClick={() => choose('local')}>
              {t('choice.local')}
            </Button>
            <Button variant="secondary" onClick={() => choose('github')}>
              GitHub
            </Button>
          </div>
        )}
      </Panel>
      <div className="flex flex-wrap justify-between gap-2">
        <Link to="/" className="flex min-h-11 items-center text-muted underline">
          {t('leave')}
        </Link>
        {next ? (
          <Link
            to={`/welcome/${next}`}
            className="flex min-h-11 items-center rounded-control bg-accent px-4 font-medium text-accent-text"
          >
            {t(done ? 'next' : 'skip')}
          </Link>
        ) : (
          <Link
            to="/"
            className="flex min-h-11 items-center rounded-control border border-border px-4 font-medium"
          >
            {t('skip')}
          </Link>
        )}
      </div>
    </div>
  );
}

export default defineRoute({ path: '/welcome/{-$step}', component: Welcome });
