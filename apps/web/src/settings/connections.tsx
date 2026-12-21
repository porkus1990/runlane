import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { PublicConnection } from '@werkbank/shared';
import { defineSection } from '../app/section.ts';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { api, errorText } from '../lib/api.ts';
import { runnersQuery } from '../runs/api.ts';

/** Local shim for the server's check result (docs/handoff/1.3.md). */
interface LastCheck {
  code: string;
  repository?: string;
  status?: number;
  missing: { permission: string; needed: string; granted: string }[];
  warnings?: string[];
}

const TYPES = ['github', 'gitea', 'gitlab', 'anthropic', 'openai'] as const;
export type Type = (typeof TYPES)[number];

const SECRET_TEXT: Record<Type, [label: string, hint: string]> = {
  github: ['form.secretGithub', 'form.secretGithubHint'],
  gitea: ['form.secretGithub', 'form.secretGiteaHint'],
  gitlab: ['form.secretGithub', 'form.secretGitlabHint'],
  anthropic: ['form.secretAnthropic', 'form.secretAnthropicHint'],
  openai: ['form.secretAnthropic', 'form.secretOpenaiHint'],
};

const queryKey = ['connections'];

function useInvalidate() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey });
}

function CheckReport({ check }: { check: LastCheck }) {
  const { t } = useTranslation('connections');
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p>{t(`check.${check.code}`, { repository: check.repository, status: check.status })}</p>
      {check.missing.length > 0 && (
        <ul className="list-disc pl-5">
          {check.missing.map((m) => (
            <li key={m.permission}>
              {t('check.missing', {
                permission: t(`permissions.${m.permission}`),
                needed: t(`check.access.${m.needed}`),
                granted: t(`check.access.${m.granted}`),
              })}
            </li>
          ))}
        </ul>
      )}
      {check.repository && check.code !== 'repository_not_found' && (
        <p className="text-muted">{t('check.repository', { repository: check.repository })}</p>
      )}
      {check.warnings?.map((warning) => (
        <p key={warning} className="text-muted">
          {t(`check.warnings.${warning}`)}
        </p>
      ))}
    </div>
  );
}

function Item({ connection }: { connection: PublicConnection }) {
  const { t } = useTranslation('connections');
  const invalidate = useInvalidate();
  const [replacing, setReplacing] = useState(false);
  const [secret, setSecret] = useState('');
  const path = `/connections/${connection.id}`;
  const check = useMutation({
    mutationFn: () => api(`${path}/check`, { method: 'POST' }),
    onSettled: invalidate,
  });
  const replace = useMutation({
    mutationFn: () => api(path, { method: 'PATCH', body: { secret } }),
    onSuccess: () => {
      setReplacing(false);
      setSecret('');
      return invalidate();
    },
  });
  const remove = useMutation({
    mutationFn: () => api(path, { method: 'DELETE' }),
    onSuccess: invalidate,
  });
  const lastCheck = connection.config['last_check'] as LastCheck | undefined;
  const checkable = (TYPES as readonly string[]).includes(connection.type);
  const error = check.error ?? replace.error ?? remove.error;

  return (
    <li
      aria-label={connection.name}
      className="flex flex-col gap-2 rounded-control border border-border p-3"
    >
      <div className="flex flex-wrap items-baseline gap-x-3">
        <span className="font-medium">{connection.name}</span>
        <span className="text-sm text-muted">
          {t(`types.${connection.type}`, { defaultValue: connection.type })}
        </span>
        <code className="text-sm break-all">{connection.secret_hint}</code>
        {typeof connection.config['base_url'] === 'string' && (
          <span className="text-sm break-all text-muted">{connection.config['base_url']}</span>
        )}
        <span className="ml-auto text-sm">{t(`status.${connection.status}`)}</span>
      </div>
      {connection.type === 'openai' && (
        <p className="text-sm text-muted">
          {t(connection.config['use_for_runs'] === 'all' ? 'form.apiRuns' : 'form.checkOnly')}
        </p>
      )}
      {lastCheck &&
        (connection.type === 'openai' && lastCheck.code === 'ok' ? (
          <p className="text-sm">{t('check.models')}</p>
        ) : (
          <CheckReport check={lastCheck} />
        ))}
      {error && <p role="alert">{errorText(t, error)}</p>}
      {replacing && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            replace.mutate();
          }}
        >
          <Field
            label={t('form.newSecret')}
            type="password"
            autoComplete="off"
            required
            minLength={8}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
          />
          <Button type="submit" disabled={replace.isPending}>
            {t('form.save')}
          </Button>
        </form>
      )}
      <div className="flex flex-wrap gap-2">
        {checkable && (
          <Button variant="secondary" disabled={check.isPending} onClick={() => check.mutate()}>
            {t(check.isPending ? 'actions.checking' : 'actions.check')}
          </Button>
        )}
        <Button variant="ghost" onClick={() => setReplacing(!replacing)}>
          {t(replacing ? 'actions.cancel' : 'actions.replace')}
        </Button>
        <Button
          variant="ghost"
          disabled={remove.isPending}
          onClick={() => {
            if (confirm(t('actions.confirmDelete', { name: connection.name }))) remove.mutate();
          }}
        >
          {t('actions.delete')}
        </Button>
      </div>
    </li>
  );
}

function AddForm({ type }: { type: Type }) {
  const { t } = useTranslation('connections');
  const invalidate = useInvalidate();
  const [apiRuns, setApiRuns] = useState(false);
  const [name, setName] = useState('');
  const [secret, setSecret] = useState('');
  const [repository, setRepository] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [createRepos, setCreateRepos] = useState(false);
  const create = useMutation({
    mutationFn: () =>
      api('/connections', {
        method: 'POST',
        body: {
          type,
          name,
          secret,
          config:
            type === 'github'
              ? { repository, create_repos: createRepos }
              : type === 'openai'
                ? { use_for_runs: apiRuns ? 'all' : 'none' }
                : type === 'anthropic'
                  ? {}
                  : { base_url: baseUrl, repository },
        },
      }),
    onSuccess: () => {
      setName('');
      setSecret('');
      setRepository('');
      setBaseUrl('');
      setCreateRepos(false);
      setApiRuns(false);
      return invalidate();
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };
  const github = type === 'github';
  const hosted = type === 'gitea' || type === 'gitlab';
  const [secretLabel, secretHint] = SECRET_TEXT[type];

  return (
    <form className="flex flex-col gap-3" onSubmit={submit}>
      <Field
        label={t('form.name')}
        required
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      {hosted && (
        <Field
          label={t('form.baseUrl')}
          hint={t('form.baseUrlHint')}
          type="url"
          required
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
        />
      )}
      <Field
        label={t(secretLabel)}
        hint={t(secretHint)}
        type="password"
        autoComplete="off"
        required
        minLength={8}
        value={secret}
        onChange={(e) => setSecret(e.target.value)}
      />
      {type === 'openai' && (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="size-5 shrink-0"
            checked={apiRuns}
            onChange={(e) => setApiRuns(e.target.checked)}
          />
          {t('form.apiRuns')}
        </label>
      )}
      {(github || hosted) && (
        <Field
          label={t('form.repository')}
          hint={t(github ? 'form.repositoryHint' : 'form.repositoryHostedHint')}
          value={repository}
          onChange={(e) => setRepository(e.target.value)}
        />
      )}
      {github && (
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={createRepos}
            onChange={(e) => setCreateRepos(e.target.checked)}
          />
          {t('form.createRepos')}
        </label>
      )}
      {create.error && <p role="alert">{errorText(t, create.error)}</p>}
      <Button type="submit" className="self-start" disabled={create.isPending}>
        {t('form.add')}
      </Button>
    </form>
  );
}

/** Kept by the notification settings (AP 3.5), which have their own section. */
const INTERNAL = ['webpush', 'ntfy', 'smtp'];

interface LoginInfo {
  status: 'chatgpt' | 'apiKey' | 'signedOut' | 'unknown' | 'unavailable';
  name?: string;
  wsl?: boolean;
}

function CodexStatus({ selected, apiRuns }: { selected: boolean; apiRuns: boolean }) {
  const { t } = useTranslation('connections');
  const login = useQuery({
    queryKey: ['codex-login'],
    queryFn: () => api<LoginInfo>('/connections/codex-login'),
    retry: false,
    staleTime: 15000,
  });
  const state = login.isError ? 'unknown' : login.data?.status;
  const connected = state === 'chatgpt';
  if (!selected && !connected) return null;
  return (
    <div className="flex flex-col gap-2 rounded-control border border-border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className={connected ? 'font-semibold text-success' : 'font-medium'}>
          {state ? t(`login.${state}`) : t('actions.checking')}
        </p>
        <Button
          variant="secondary"
          disabled={login.isFetching}
          onClick={() => void login.refetch()}
        >
          {t(login.isFetching ? 'actions.checking' : 'login.refresh')}
        </Button>
      </div>
      {login.data?.name && (
        <p className="text-muted">
          {t('login.runner', { name: login.data.name })}
          {login.data.wsl ? ' (WSL)' : ''}
        </p>
      )}
      {connected && (
        <p className={apiRuns ? 'text-warning' : ''}>
          {t(apiRuns ? 'login.override' : 'login.ready')}
        </p>
      )}
      {selected && state && !connected && (
        <details>
          <summary className="cursor-pointer py-2">{t('login.help')}</summary>
          <p>{t('form.chatLogin')}</p>
          <pre className="my-2 rounded-control bg-surface-2 p-3">
            <code>{'codex login\ncodex login status'}</code>
          </pre>
          <a
            className="text-accent underline"
            href="https://learn.chatgpt.com/docs/auth"
            target="_blank"
            rel="noreferrer"
          >
            {t('form.chatHelp')}
          </a>
        </details>
      )}
    </div>
  );
}

export function Connections({ initial = 'github' }: { initial?: Type } = {}) {
  const { t } = useTranslation('connections');
  const [type, setType] = useState<Type | 'chatgpt'>(initial);
  const runners = useQuery({ ...runnersQuery, enabled: type === 'chatgpt' });
  const codex = runners.data?.filter(
    (r) => r.kind !== 'embedded' && r.capabilities.executors.includes('codex-cli'),
  );
  const list = useQuery({
    queryKey,
    queryFn: () => api<{ connections: PublicConnection[] }>('/connections'),
  });
  const shown = list.data?.connections.filter((c) => !INTERNAL.includes(c.type));
  const status = (
    <CodexStatus
      selected={type === 'chatgpt'}
      apiRuns={
        !!shown?.some(
          (c) =>
            c.type === 'openai' &&
            c.status !== 'error' &&
            c.secret_hint &&
            c.config['use_for_runs'] === 'all',
        )
      }
    />
  );
  return (
    <>
      <p className="text-sm text-muted">{t('intro')}</p>
      {list.error && <p role="alert">{errorText(t, list.error)}</p>}
      {type !== 'chatgpt' && status}
      {shown?.length === 0 && type !== 'chatgpt' && <p>{t('empty')}</p>}
      <ul className="flex flex-col gap-2">
        {shown?.map((connection) => (
          <Item key={connection.id} connection={connection} />
        ))}
      </ul>
      <label className="flex flex-col gap-1.5 border-t border-border pt-3 text-sm font-medium">
        {t('form.type')}
        <select
          className="min-h-11 rounded-control border border-border bg-bg px-3 text-base font-normal"
          value={type}
          onChange={(e) => setType(e.target.value as typeof type)}
        >
          {[...TYPES, 'chatgpt'].map((each) => (
            <option key={each} value={each}>
              {t(`types.${each}`)}
            </option>
          ))}
        </select>
      </label>
      {type === 'chatgpt' ? (
        <>
          {status}
          {!!codex?.length && (
            <p className="text-sm text-muted">
              {t('form.codexHosts', { names: codex.map((r) => r.name).join(', ') })}
            </p>
          )}
          {runners.error && <p role="alert">{errorText(t, runners.error)}</p>}
        </>
      ) : (
        <AddForm key={type} type={type} />
      )}
    </>
  );
}

export default defineSection({
  ownerOnly: true,
  titleKey: 'connections:title',
  order: 20,
  component: Connections,
});
