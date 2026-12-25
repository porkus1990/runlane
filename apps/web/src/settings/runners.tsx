import { useConfirm } from '../components/Confirmation.tsx';
/** Runner inventory, device pairing and manual access for older clients. */
import { useRunnerName } from '../components/system-text.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { isOlderVersion, RUNNER_VERSION } from '@runlane/runner-core/version';
import type { PublicApiToken, Runner } from '@runlane/shared';
import { defineSection } from '../app/section.ts';
import { Button } from '../components/Button.tsx';
import { formatTime } from '../components/card/actor.ts';
import { Field } from '../components/Field.tsx';
import { Select } from '../components/Select.tsx';
import { projectsQuery } from '../board/api.ts';
import { meQuery } from '../lib/auth.ts';
import { api, errorText } from '../lib/api.ts';
import { useServerEvent } from '../lib/events.ts';
import { runnersQuery } from '../runs/api.ts';
import {
  GLOBAL_WRITE_MAX_DAYS,
  isGlobalWrite,
  tokenBadges,
  tokenBody,
  type TokenKind,
} from '../lib/tokens.ts';

const tokensQuery = {
  queryKey: ['api-tokens'],
  queryFn: () => api<{ tokens: PublicApiToken[] }>('/api-tokens').then((r) => r.tokens),
};

const STATUS_STYLES = { online: 'text-success', busy: 'text-accent', offline: 'text-muted' };

const GLOBAL = 'all-projects';
const MANUAL_EXPIRY_DAYS = 30;
const installCommand = (manual = false) =>
  `node runlane-runner.mjs runner install --server '${location.origin}'${manual ? ' --manual-token' : ''}`;

function Copy({ text, label }: { text: string; label: string }) {
  const { t } = useTranslation('runners');
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="text-sm font-medium">{label}</p>
      <code className="rounded-control bg-surface-2 p-2 text-xs break-all select-all">{text}</code>
      {navigator.clipboard && (
        <Button
          variant="secondary"
          className="self-start"
          onClick={() =>
            void navigator.clipboard.writeText(text).then(
              () => setStatus('copied'),
              () => setStatus('failed'),
            )
          }
        >
          {t('copy', { label })}
        </Button>
      )}
      {status !== 'idle' && (
        <p role="status" className="text-sm">
          {t(status === 'copied' ? 'copied' : 'copyFailed')}
        </p>
      )}
    </div>
  );
}

function AccessProject({
  value,
  onChange,
  global = false,
}: {
  value: string;
  onChange: (value: string) => void;
  global?: boolean;
}) {
  const { t } = useTranslation('runners');
  const projects = useQuery(projectsQuery);
  const team = useQuery({
    queryKey: ['team'],
    queryFn: () => api<{ teamProfile?: boolean }>('/team'),
    enabled: global,
  });
  return (
    <>
      <Select
        label={t('project')}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required
      >
        <option value="" disabled>
          {t('chooseProject')}
        </option>
        {projects.data?.map((project) => (
          <option key={project.id} value={project.id}>
            {project.name}
          </option>
        ))}
        {global && team.data && !team.data.teamProfile && (
          <option value={GLOBAL}>{t('globalAccess')}</option>
        )}
      </Select>
      {projects.error && <p role="alert">{errorText(t, projects.error)}</p>}
    </>
  );
}

interface PairingRequest {
  name: string;
  version: string;
  expires_at: string;
}

function PairDevice({ projectId }: { projectId?: string }) {
  const { t } = useTranslation('runners');
  const client = useQueryClient();
  const projects = useQuery(projectsQuery);
  const bundle = useQuery({
    queryKey: ['runner-package'],
    queryFn: () =>
      api<{ available: boolean; version: string; url: string | null; setup_url?: string | null }>(
        '/runners/package',
      ),
  });
  const [code, setCode] = useState('');
  const [project, setProject] = useState('');
  const [outcome, setOutcome] = useState<'approve' | 'reject'>();
  const selectedProject =
    project || projectId || (projects.data?.length === 1 ? (projects.data[0]?.id ?? '') : '');
  const projectName = projects.data?.find((item) => item.id === selectedProject)?.name;
  const inspect = useMutation({
    mutationFn: (entered: string) =>
      api<PairingRequest>('/runners/pairing/inspect', {
        method: 'POST',
        body: { code: entered },
      }),
  });
  const decide = useMutation({
    mutationFn: (action: 'approve' | 'reject') =>
      api(`/runners/pairing/${action}`, {
        method: 'POST',
        body:
          action === 'approve'
            ? { code: code.trim(), project_id: selectedProject }
            : { code: code.trim() },
      }),
    onSuccess: (_, action) => {
      setOutcome(action);
      setCode('');
      inspect.reset();
      void client.invalidateQueries({ queryKey: tokensQuery.queryKey });
    },
  });
  const error = bundle.error ?? inspect.error ?? decide.error;
  return (
    <div className="flex flex-col gap-3 border-t border-border pt-3">
      <h3 className="font-medium">{t('pair.title')}</h3>
      {bundle.data?.available && bundle.data.url ? (
        <a className="self-start text-accent underline" href={bundle.data.url} download>
          {t('pair.download', { version: bundle.data.version })}
        </a>
      ) : bundle.isSuccess ? (
        <p className="text-sm text-muted">{t('pair.packageUnavailable')}</p>
      ) : bundle.isPending ? (
        <p role="status">{t('common:loading')}</p>
      ) : null}
      {bundle.data?.setup_url && (
        <a className="self-start text-accent underline" href={bundle.data.setup_url} download>
          {t('pair.downloadAccount')}
        </a>
      )}
      <Copy label={t('add.command')} text={installCommand()} />
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (inspect.isPending || decide.isPending || inspect.data) return;
          decide.reset();
          setOutcome(undefined);
          inspect.mutate(code.trim());
        }}
      >
        <Field
          label={t('pair.code')}
          hint={t('pair.codeHint')}
          required
          maxLength={32}
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="characters"
          value={code}
          disabled={inspect.isPending || decide.isPending}
          onChange={(event) => {
            inspect.reset();
            decide.reset();
            setOutcome(undefined);
            setCode(event.target.value.toUpperCase());
          }}
        />
        {!inspect.data && (
          <Button
            type="submit"
            variant="secondary"
            className="self-start"
            disabled={!code.trim() || inspect.isPending}
          >
            {t('pair.inspect')}
          </Button>
        )}
      </form>
      {inspect.data && (
        <section
          aria-label={t('pair.details')}
          className="flex flex-col gap-3 rounded-control border border-border p-3"
        >
          <div role="status" className="wrap-anywhere">
            <p>{t('pair.device', { name: inspect.data.name, version: inspect.data.version })}</p>
            <p>{t('pair.deadline', { time: formatTime(inspect.data.expires_at) })}</p>
          </div>
          <AccessProject value={selectedProject} onChange={setProject} />
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={!projectName || decide.isPending}
              onClick={() => decide.mutate('approve')}
            >
              {projectName ? t('pair.approveProject', { name: projectName }) : t('pair.approve')}
            </Button>
            <Button
              variant="secondary"
              disabled={decide.isPending}
              onClick={() => decide.mutate('reject')}
            >
              {t('pair.reject')}
            </Button>
          </div>
        </section>
      )}
      {outcome && <p role="status">{t(`pair.${outcome}Done`)}</p>}
      {error && <p role="alert">{errorText(t, error)}</p>}
    </div>
  );
}

function Item({ runner }: { runner: Runner }) {
  const { t } = useTranslation('runners');
  const name = useRunnerName()(runner);
  const { capabilities, limits } = runner;
  const lines = [
    [t('executors'), capabilities.executors.join(', ')],
    [t('tools'), capabilities.tools.join(', ')],
    [t('labels'), capabilities.labels.join(', ')],
    [t('maxParallel'), String(limits.max_parallel)],
    [t('version'), runner.version ?? ''],
    [t('isolationLabel'), t('isolation.' + (capabilities.execution?.isolation ?? 'unknown'))],
    [t('noShellExecutors'), capabilities.execution?.no_shell.join(', ') ?? ''],
    [t('seen'), runner.last_seen_at ? formatTime(runner.last_seen_at) : ''],
  ];
  return (
    <li aria-label={name} className="flex flex-col gap-1 rounded-control border border-border p-3">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <span className="font-medium break-all">{name}</span>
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

function Badge({ children }: { children: string }) {
  return (
    <span className="rounded-control border border-warning px-1.5 text-xs text-warning">
      {children}
    </span>
  );
}

/** Manual runner access and API tokens (kind and lifetime, HS-4); pairing is the normal way. */
function Tokens({ projectId }: { projectId?: string }) {
  const { t } = useTranslation('runners');
  const ask = useConfirm();
  const client = useQueryClient();
  const invalidate = () => client.invalidateQueries({ queryKey: tokensQuery.queryKey });
  const tokens = useQuery(tokensQuery);
  const projects = useQuery(projectsQuery);
  const [project, setProject] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<TokenKind>('runner');
  const [days, setDays] = useState(MANUAL_EXPIRY_DAYS);
  const [confirmed, setConfirmed] = useState(false);
  const selectedProject =
    project || projectId || (projects.data?.length === 1 ? (projects.data[0]?.id ?? '') : '');
  const global = selectedProject === GLOBAL;
  const binding = global ? '' : selectedProject;
  const globalWrite = global && isGlobalWrite(kind, binding);
  const globalRunner = global && kind === 'runner';
  const needsConfirmation = globalWrite || globalRunner;
  // A global write token lives 30 days at most, so the field follows the choice.
  const capDays = (nextKind: TokenKind, nextProject: string) => {
    if (nextProject === GLOBAL && nextKind === 'write')
      setDays((d) => Math.min(d, GLOBAL_WRITE_MAX_DAYS));
  };
  const create = useMutation({
    mutationFn: () =>
      api<{ secret: string; token: PublicApiToken }>('/api-tokens', {
        method: 'POST',
        body: {
          ...tokenBody({ name, kind, project: binding, days, confirmed }),
          ...(globalRunner ? { allow_global: true } : {}),
        },
      }),
    onSuccess: () => {
      setName('');
      setConfirmed(false);
      return invalidate();
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/api-tokens/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      create.reset();
      await Promise.all([invalidate(), client.invalidateQueries({ queryKey: ['runners'] })]);
    },
  });
  const blocked = !selectedProject || (needsConfirmation && !confirmed);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!blocked && !create.isPending) create.mutate();
  };
  const error = tokens.error ?? create.error ?? revoke.error;
  const own = tokens.data ?? [];
  const created = create.data;

  return (
    <div className="flex flex-col gap-3 border-t border-border pt-3">
      <details
        onToggle={(event) => {
          if (!event.currentTarget.open) create.reset();
        }}
      >
        <summary className="min-h-11 cursor-pointer py-2 font-medium">{t('add.title')}</summary>
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted">{t('add.hint', { days })}</p>
          <form onSubmit={submit} className="flex flex-col gap-2">
            <Field
              label={t(kind === 'runner' ? 'add.name' : 'add.tokenName')}
              required
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <AccessProject
              global
              value={selectedProject}
              onChange={(value) => {
                setConfirmed(false);
                setProject(value);
                capDays(kind, value);
              }}
            />
            <Select
              label={t('add.kind')}
              value={kind}
              onChange={(e) => {
                const next = e.target.value as TokenKind;
                setConfirmed(false);
                setKind(next);
                capDays(next, selectedProject);
              }}
            >
              {(['runner', 'read', 'write'] as const).map((value) => (
                <option key={value} value={value}>
                  {t(`add.kinds.${value}`)}
                </option>
              ))}
            </Select>
            <Field
              label={t('add.days')}
              hint={t('add.daysHint', { max: globalWrite ? GLOBAL_WRITE_MAX_DAYS : 365 })}
              type="number"
              required
              min={1}
              max={globalWrite ? GLOBAL_WRITE_MAX_DAYS : 3650}
              value={days}
              onChange={(e) => setDays(Number(e.target.value))}
            />
            {globalWrite && (
              <p role="alert" className="text-sm text-warning">
                {t('add.globalWriteWarning')}
              </p>
            )}
            {needsConfirmation && (
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  required
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                {t(globalWrite ? 'add.globalWriteConfirm' : 'allowGlobal')}
              </label>
            )}
            <Button type="submit" className="self-start" disabled={create.isPending || blocked}>
              {t('add.create')}
            </Button>
          </form>
          {created && (
            <div className="flex flex-col gap-3 rounded-control border border-warning p-3">
              <p role="status" className="text-sm">
                {t('add.once')}
              </p>
              {created.token.scopes.includes('runner') && (
                <Copy label={t('add.command')} text={installCommand(true)} />
              )}
              <Copy label={t('add.token')} text={created.secret} />
              <Button variant="ghost" className="self-start" onClick={() => create.reset()}>
                {t('add.hide')}
              </Button>
            </div>
          )}
        </div>
      </details>
      {error && <p role="alert">{errorText(t, error)}</p>}
      {own.length > 0 && (
        <>
          <h3 className="font-medium">{t('accessTitle')}</h3>
          <ul className="flex flex-col gap-1">
            {own.map((token) => {
              const badges = tokenBadges(token);
              return (
                <li
                  key={token.id}
                  aria-label={token.name}
                  className="flex flex-wrap items-center gap-x-3"
                >
                  <span className="break-all">
                    {token.name} ·{' '}
                    {token.project_id
                      ? (projects.data?.find((p) => p.id === token.project_id)?.name ??
                        token.project_id)
                      : t('globalAccess')}
                  </span>
                  <span className="text-sm text-muted">
                    {token.expires_at
                      ? t(badges.expired ? 'expired' : 'expires', {
                          time: formatTime(token.expires_at),
                        })
                      : t('noExpiry')}
                  </span>
                  {badges.unlimited && <Badge>{t('list.unlimited')}</Badge>}
                  {badges.globalWrite && <Badge>{t('list.globalWrite')}</Badge>}
                  {badges.expiresInDays !== null && (
                    <Badge>{t('list.expiresSoon', { count: badges.expiresInDays })}</Badge>
                  )}
                  <Button
                    variant="ghost"
                    className="ml-auto"
                    disabled={revoke.isPending}
                    onClick={async () => {
                      if (await ask(t('confirmRevoke', { name: token.name })))
                        revoke.mutate(token.id);
                    }}
                  >
                    {t('revoke', { name: token.name })}
                  </Button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

export function Runners({ projectId }: { projectId?: string } = {}) {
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
      {owner && (
        <>
          <PairDevice projectId={projectId} />
          <Tokens projectId={projectId} />
        </>
      )}
    </>
  );
}

export default defineSection({ titleKey: 'runners:title', order: 30, component: Runners });
