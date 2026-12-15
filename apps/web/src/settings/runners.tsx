/** Runners (PLAN 11.7): list, new token and the command that connects one. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { isOlderVersion, RUNNER_VERSION } from '@werkbank/runner-core/version';
import type { PublicApiToken, Runner } from '@werkbank/shared';
import { defineSection } from '../app/section.ts';
import { Button } from '../components/Button.tsx';
import { formatTime } from '../components/card/actor.ts';
import { Field } from '../components/Field.tsx';
import { projectsQuery } from '../board/api.ts';
import { meQuery } from '../lib/auth.ts';
import { api, errorText } from '../lib/api.ts';
import { useServerEvent } from '../lib/events.ts';
import { runnersQuery } from '../runs/api.ts';

const tokensQuery = {
  queryKey: ['api-tokens'],
  queryFn: () => api<{ tokens: PublicApiToken[] }>('/api-tokens').then((r) => r.tokens),
};

const STATUS_STYLES = { online: 'text-success', busy: 'text-accent', offline: 'text-muted' };

/** The runner is one file, built in the repository (docs/betrieb.md). */
const BUILD_COMMAND = 'pnpm --filter @werkbank/runner build';
const installCommand = (token: string) =>
  `WERKBANK_RUNNER_TOKEN=${token} node werkbank-runner.mjs runner install --server ${location.origin}`;

function Copy({ text, label }: { text: string; label: string }) {
  const { t } = useTranslation('runners');
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm font-medium">{label}</p>
      <code className="rounded-control bg-surface-2 p-2 text-xs break-all select-all">{text}</code>
      {/* The clipboard only exists over https and on localhost; otherwise select the text. */}
      {navigator.clipboard && (
        <Button
          variant="secondary"
          className="self-start"
          onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}
        >
          {t(copied ? 'copied' : 'copy', { label })}
        </Button>
      )}
    </div>
  );
}

function Item({ runner }: { runner: Runner }) {
  const { t } = useTranslation('runners');
  const { capabilities, limits } = runner;
  const lines = [
    [t('executors'), capabilities.executors.join(', ')],
    [t('tools'), capabilities.tools.join(', ')],
    [t('labels'), capabilities.labels.join(', ')],
    [t('maxParallel'), String(limits.max_parallel)],
    [t('version'), runner.version ?? ''],
    [t('seen'), runner.last_seen_at ? formatTime(runner.last_seen_at) : ''],
  ];
  return (
    <li
      aria-label={runner.name}
      className="flex flex-col gap-1 rounded-control border border-border p-3"
    >
      <div className="flex flex-wrap items-baseline gap-x-3">
        <span className="font-medium break-all">{runner.name}</span>
        <span className="text-sm text-muted">{t(`kind.${runner.kind}`)}</span>
        <span className={`ml-auto text-sm font-medium ${STATUS_STYLES[runner.status]}`}>
          {t(`status.${runner.status}`)}
        </span>
      </div>
      {runner.version && isOlderVersion(runner.version, RUNNER_VERSION) && (
        <p className="text-sm text-warning">{t('outdated', { version: RUNNER_VERSION })}</p>
      )}
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 text-sm">
        {lines.map(([label, value]) =>
          value ? (
            <div key={label} className="contents">
              <dt className="text-muted">{label}</dt>
              <dd className="min-w-0 break-words">{value}</dd>
            </div>
          ) : null,
        )}
      </dl>
    </li>
  );
}

function Tokens() {
  const { t } = useTranslation('runners');
  const client = useQueryClient();
  const invalidate = () => client.invalidateQueries({ queryKey: tokensQuery.queryKey });
  const tokens = useQuery(tokensQuery);
  const projects = useQuery(projectsQuery);
  const [project, setProject] = useState('');
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () =>
      api<{ secret: string }>('/api-tokens', {
        method: 'POST',
        body: { name, project_id: project || null, scopes: ['runner'] },
      }),
    onSuccess: () => {
      setName('');
      return invalidate();
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/api-tokens/${id}`, { method: 'DELETE' }),
    onSuccess: invalidate,
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };
  const error = tokens.error ?? create.error ?? revoke.error;
  const own = tokens.data?.filter((token) => token.scopes.includes('runner')) ?? [];

  return (
    <div className="flex flex-col gap-3 border-t border-border pt-3">
      <h3 className="font-medium">{t('add.title')}</h3>
      <p className="text-sm text-muted">{t('add.hint')}</p>
      <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <Field
          label={t('add.name')}
          required
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <label className="flex min-w-0 flex-col gap-1.5 text-sm">
          {t('project')}
          <select
            className="min-h-11 rounded-control border border-border bg-bg px-2"
            value={project}
            onChange={(e) => setProject(e.target.value)}
          >
            <option value="">{t('globalAccess')}</option>
            {projects.data?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <Button type="submit" disabled={create.isPending}>
          {t('add.create')}
        </Button>
      </form>
      {create.data && (
        <div className="flex flex-col gap-3 rounded-control border border-warning p-3">
          <p className="text-sm">{t('add.once')}</p>
          <Copy label={t('add.build')} text={BUILD_COMMAND} />
          <Copy label={t('add.command')} text={installCommand(create.data.secret)} />
          <Copy label={t('add.token')} text={create.data.secret} />
        </div>
      )}
      {error && <p role="alert">{errorText(t, error)}</p>}
      {own.length > 0 && (
        <ul className="flex flex-col">
          {own.map((token) => (
            <li key={token.id} className="flex flex-wrap items-center gap-x-3">
              <span className="break-all">
                {token.name} ·{' '}
                {token.project_id
                  ? (projects.data?.find((p) => p.id === token.project_id)?.name ??
                    token.project_id)
                  : t('globalAccess')}
              </span>
              <span className="text-sm text-muted">{formatTime(token.created_at)}</span>
              <Button
                variant="ghost"
                className="ml-auto"
                disabled={revoke.isPending}
                onClick={() => {
                  if (confirm(t('confirmRevoke', { name: token.name }))) revoke.mutate(token.id);
                }}
              >
                {t('revoke', { name: token.name })}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Runners() {
  const { t } = useTranslation('runners');
  const client = useQueryClient();
  const runners = useQuery(runnersQuery);
  const owner = useQuery(meQuery).data?.role === 'owner';
  useServerEvent('runner', () => void client.invalidateQueries({ queryKey: ['runners'] }));
  return (
    <>
      {runners.error && <p role="alert">{errorText(t, runners.error)}</p>}
      {runners.data?.length === 0 && <p>{t('empty')}</p>}
      <ul className="flex flex-col gap-2">
        {runners.data?.map((runner) => (
          <Item key={runner.id} runner={runner} />
        ))}
      </ul>
      {owner && <Tokens />}
    </>
  );
}

export default defineSection({ titleKey: 'runners:title', order: 30, component: Runners });
