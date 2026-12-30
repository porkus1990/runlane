/**
 * Repositories and commands of a project. The server accepts changes of both only from the
 * logged-in owner: they decide what runs on a runner and where the code goes.
 */
import {
  executionProfileOf,
  executionProfileSchema,
  USD_MICROS,
  usdMicros,
  type Project,
  type ProjectRepo,
  type PublicConnection,
} from '@runlane/shared';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { meQuery } from '../../lib/auth.ts';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Dialog } from '../Dialog.tsx';
import { Field } from '../Field.tsx';
import { Select } from '../Select.tsx';
import { PluginRelease } from './PluginRelease.tsx';
import { LimitsForm } from './ProjectLimits.tsx';
import { ProjectParallel } from './ProjectParallel.tsx';
import { ProjectDanger } from './ProjectDanger.tsx';
import { ProjectGeneral } from './ProjectGeneral.tsx';
import { isPractice } from '../../lib/practice.ts';
import { Glyph } from '../Glyph.tsx';
import { ProjectAutomation } from './ProjectAutomation.tsx';

const PROVIDERS = ['github', 'gitea', 'gitlab', 'local'] as const;

function Commands({ project }: { project: Project }) {
  const { t } = useTranslation('project');
  const client = useQueryClient();
  const [independent, setIndependent] = useState(!!project.defaults.independent_approval);
  const [requireChecks, setRequireChecks] = useState(project.defaults.require_pr_checks !== false);
  const [untrusted, setUntrusted] = useState(project.defaults.untrusted_code === true);
  const [profile, setProfile] = useState(executionProfileOf(project.defaults));
  const [strict, setStrict] = useState(project.defaults.strict_budget === true);
  const [dataClass, setDataClass] = useState(project.defaults.model_data_class ?? 'standard');
  const [setup, setSetup] = useState(project.defaults.setup_command ?? '');
  const [test, setTest] = useState(project.defaults.test_command ?? '');
  const [tools, setTools] = useState((project.defaults.required_tools ?? []).join(', '));
  const [rounds, setRounds] = useState(String(project.defaults.repair_rounds ?? 2));
  const [ciRepair, setCiRepair] = useState(project.defaults.ci_repair === true);
  const [reviewRework, setReviewRework] = useState(project.defaults.review_rework === true);
  const save = useMutation({
    mutationFn: () => {
      const {
        setup_command: _setup,
        test_command: _test,
        required_tools: _tools,
        ...rest
      } = project.defaults;
      const required = [...new Set(tools.split(/[\s,]+/).filter(Boolean))];
      const defaults = {
        ...rest,
        require_pr_checks: requireChecks,
        repair_rounds: Number(rounds),
        ci_repair: ciRepair,
        review_rework: reviewRework,
        independent_approval: independent,
        strict_budget: strict,
        model_data_class: dataClass,
        execution_profile: untrusted ? 'isolated' : profile,
        untrusted_code: untrusted,
        ...(setup.trim() ? { setup_command: setup.trim() } : {}),
        ...(test.trim() ? { test_command: test.trim() } : {}),
        ...(required.length ? { required_tools: required } : {}),
      };
      return api(`/projects/${project.id}`, { method: 'PATCH', body: { defaults } });
    },
    onSuccess: () =>
      Promise.all(
        ['board', 'projects', 'runs', 'workspace'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      ),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <h3 className="font-semibold">{t('commands')}</h3>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-1"
          checked={untrusted}
          onChange={(e) => {
            setUntrusted(e.target.checked);
            if (e.target.checked) setProfile('isolated');
          }}
        />
        {t('execution.untrusted')}
      </label>
      <Select
        label={t('execution.label')}
        value={profile ?? ''}
        disabled={untrusted}
        onChange={(e) => {
          setProfile(executionProfileSchema.parse(e.target.value));
        }}
      >
        {profile === null && (
          <option value="" disabled>
            {t('execution.unknown_profile')}
          </option>
        )}
        {executionProfileSchema.options.map((value) => (
          <option key={value} value={value}>
            {t('execution.' + value)}
          </option>
        ))}
      </Select>
      {profile && <p className="text-sm text-muted">{t('execution.' + profile + '_hint')}</p>}
      <Select
        label={t('modelDataClass.label')}
        value={dataClass}
        onChange={(event) =>
          setDataClass(event.target.value === 'restricted' ? 'restricted' : 'standard')
        }
      >
        <option value="standard">{t('modelDataClass.standard')}</option>
        <option value="restricted">{t('modelDataClass.restricted')}</option>
      </Select>
      <p className="text-sm text-muted">{t('commandsHint')}</p>
      <Field label={t('setupCommand')} value={setup} onChange={(e) => setSetup(e.target.value)} />
      <Field label={t('testCommand')} value={test} onChange={(e) => setTest(e.target.value)} />
      <Field
        label={t('requiredTools')}
        placeholder="node, pnpm"
        value={tools}
        onChange={(e) => setTools(e.target.value)}
      />
      <p className="text-sm text-muted">{t('requiredToolsHint')}</p>
      <Select label={t('repair.rounds')} value={rounds} onChange={(e) => setRounds(e.target.value)}>
        {[0, 1, 2, 3, 4, 5].map((n) => (
          <option key={n} value={n}>
            {n === 0 ? t('repair.off') : n}
          </option>
        ))}
      </Select>
      <p className="text-sm text-muted">{t('repair.hint')}</p>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-1"
          checked={ciRepair}
          disabled={rounds === '0'}
          onChange={(e) => setCiRepair(e.target.checked)}
        />
        {t('repair.ci')}
      </label>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-1"
          checked={reviewRework}
          onChange={(e) => setReviewRework(e.target.checked)}
        />
        {t('repair.review')}
      </label>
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
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-1"
          checked={strict}
          onChange={(e) => setStrict(e.target.checked)}
        />
        {t('costs:strictToggle')}
      </label>
      <Button type="submit" variant="secondary" disabled={save.isPending || profile === null}>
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

/** The daily budget is stored twice (running total and reservations); the lower one binds. */
function dailyBudget({ daily_budget_usd: usd, daily_budget_micros: micros }: Project['defaults']) {
  const set = [usd, micros === undefined ? undefined : micros / USD_MICROS].filter(
    (value) => value !== undefined,
  );
  return set.length ? String(Math.min(...set)) : '';
}

const LIMIT_KEYS = ['daily_budget_usd', 'max_cost_usd', 'max_turns', 'max_tokens'] as const;

function Budget({ project }: { project: Project }) {
  const { t } = useTranslation('project');
  const client = useQueryClient();
  const initial = (key: (typeof LIMIT_KEYS)[number]) => project.defaults[key]?.toString() ?? '';
  const [values, setValues] = useState({
    daily_budget_usd: dailyBudget(project.defaults),
    max_cost_usd: initial('max_cost_usd'),
    max_turns: initial('max_turns'),
    max_tokens: initial('max_tokens'),
  });
  const save = useMutation({
    mutationFn: () => {
      const rest: Record<string, unknown> = { ...project.defaults };
      for (const key of LIMIT_KEYS) {
        delete rest[key];
        if (values[key].trim() !== '') rest[key] = Number(values[key]);
      }
      delete rest.daily_budget_micros;
      if (rest.daily_budget_usd !== undefined)
        rest.daily_budget_micros = usdMicros(Number(rest.daily_budget_usd));
      return api(`/projects/${project.id}`, { method: 'PATCH', body: { defaults: rest } });
    },
    onSuccess: () => refreshRepositories(client),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };
  const field = (key: (typeof LIMIT_KEYS)[number], label: string, step: string) => (
    <Field
      label={label}
      type="number"
      min={0}
      step={step}
      value={values[key]}
      onChange={(e) => setValues({ ...values, [key]: e.target.value })}
    />
  );
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <h3 className="font-semibold">{t('budget')}</h3>
      <p className="text-sm text-muted">{t('budgetHint')}</p>
      {field('daily_budget_usd', t('dailyBudget'), '0.01')}
      {field('max_cost_usd', t('maxCost'), '0.01')}
      {field('max_turns', t('maxTurns'), '1')}
      {field('max_tokens', t('maxTokens'), '1')}
      <Button type="submit" variant="secondary" disabled={save.isPending}>
        {t('saveBudget')}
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
    mutationFn: ({
      check,
      ...body
    }: Pick<
      ProjectRepo,
      'provider' | 'owner' | 'name' | 'default_branch' | 'connection_id' | 'local_path'
    > & { check?: boolean }) =>
      // With `check` the server saves nothing while it has something to say about the folder.
      api<{ repo?: ProjectRepo; warning?: 'path_missing' | 'not_a_repo' }>(
        `/projects/${projectId}/repos${check ? '?check=true' : ''}`,
        { method: 'POST', body },
      ),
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
  // Shown only while the path it was given for is still the one in the field.
  const warning =
    !add.data?.repo && add.variables?.local_path === values.local_path.trim()
      ? add.data?.warning
      : undefined;
  const link = (check: boolean) =>
    add.mutate(
      {
        check,
        provider,
        owner: local ? '' : values.owner.trim(),
        name: values.name.trim(),
        default_branch: values.default_branch.trim() || 'main',
        connection_id: local ? null : values.connection_id || null,
        local_path: local ? values.local_path.trim() || null : null,
      },
      {
        onSuccess: (result) => {
          if (result.warning && !result.repo) return;
          setValues(EMPTY);
          onLinked?.();
        },
      },
    );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    link(local);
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
      {local && warning && (
        <div role="alert" className="flex flex-col items-start gap-2 text-warning">
          <p>{t('pathWarning.' + warning)}</p>
          <Button variant="secondary" disabled={add.isPending} onClick={() => link(false)}>
            {t('pathWarning.saveAnyway')}
          </Button>
        </div>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {errorText(t, error)}
        </p>
      )}
    </section>
  );
}

export function ProjectSettings({
  project,
  repos,
  automationOnly,
}: {
  project: Project;
  repos: ProjectRepo[];
  automationOnly?: boolean;
}) {
  const { t } = useTranslation('project');
  const [open, setOpen] = useState(false);
  const owner = useQuery(meQuery).data?.role === 'owner';
  if (!owner) return null;
  if (automationOnly)
    return isPractice ? null : (
      <>
        <button
          type="button"
          className="tool shrink-0"
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          <Glyph name="Zap" size={16} />
          {t('orders:title')}
        </button>
        {open && (
          <Dialog title={t('orders:title')} onClose={() => setOpen(false)}>
            <ProjectAutomation project={project} repos={repos} initiallyOpen />
          </Dialog>
        )}
      </>
    );
  return (
    <>
      <Button variant="ghost" className="shrink-0" onClick={() => setOpen(true)}>
        {t('button')}
      </Button>
      {open && (
        <Dialog title={t('title')} onClose={() => setOpen(false)}>
          <ProjectGeneral project={project} />
          <ProjectAutomation project={project} repos={repos} />
          <Repositories project={project} repos={repos} />
          <Commands project={project} />
          <ProjectParallel project={project} />
          <Budget project={project} />
          <LimitsForm project={project} />
          <PluginRelease project={project} />
          <ProjectDanger project={project} />
        </Dialog>
      )}
    </>
  );
}
