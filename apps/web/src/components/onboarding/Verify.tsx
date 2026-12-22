import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { Runner } from '@werkbank/shared';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../../i18n/format.ts';
import { api, ApiRequestError, errorText } from '../../lib/api.ts';
import { useServerEvent } from '../../lib/events.ts';
import { diagnosticsQuery } from '../../system/api.ts';
import { Button } from '../Button.tsx';
import { Select } from '../Select.tsx';
import { readProgress, writeProgress } from './progress.ts';

type AgentAuth = 'ready' | 'missing' | 'unknown';
type SetupRunner = Pick<Runner, 'id' | 'name' | 'status' | 'kind' | 'version'> & {
  capabilities: Runner['capabilities'] & { agent_auth?: Record<string, AgentAuth> };
};

interface ExampleResult {
  ok: boolean;
  reason: 'ok' | 'offline' | 'git' | 'failed' | 'upgrade';
  checked_at: string;
}

interface ExampleProgress {
  requestId?: string;
  result?: ExampleResult;
}

function requestId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  // getRandomValues is also available on operator-managed private HTTP origins.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

function Example({
  projectId,
  runner,
  userId,
}: {
  projectId: string;
  runner: SetupRunner;
  userId: string;
}) {
  const { t } = useTranslation('onboarding');
  const key = `example.${userId}.${projectId}.${runner.id}`;
  const [progress, setProgress] = useState(() => readProgress<ExampleProgress>(key, {}));
  const active = useRef(false);
  const run = useMutation({
    mutationFn: (id: string) =>
      api<ExampleResult>('/diagnostics/example', {
        method: 'POST',
        body: { project_id: projectId, runner_id: runner.id, request_id: id },
      }),
  });
  const save = (next: ExampleProgress) => {
    writeProgress(key, next);
    setProgress(next);
  };
  const available =
    runner.status !== 'offline' &&
    runner.capabilities.tools.includes('git') &&
    runner.capabilities.tools.includes('local-example');
  async function start() {
    if (active.current || !available) return;
    active.current = true;
    const id = progress.requestId ?? requestId();
    save({ ...progress, requestId: id });
    try {
      save({ result: await run.mutateAsync(id) });
    } catch (error) {
      // A transport failure may have happened after the server started the example.
      if (error instanceof ApiRequestError && error.status > 0) save({ result: progress.result });
    } finally {
      active.current = false;
    }
  }
  return (
    <section
      className="flex flex-col items-start gap-2 border-t border-border pt-3"
      aria-label={t('verify.example.title')}
    >
      <h3 className="font-medium">{t('verify.example.title')}</h3>
      <p className="text-sm text-muted">{t('verify.example.hint')}</p>
      <Button disabled={!available || run.isPending} onClick={() => void start()}>
        {t(
          run.isPending
            ? 'verify.example.running'
            : progress.requestId
              ? 'verify.example.resume'
              : progress.result
                ? 'verify.example.again'
                : 'verify.example.start',
        )}
      </Button>
      {progress.result && (
        <p role="status" className={progress.result.ok ? 'text-success' : 'text-warning'}>
          {t('verify.example.checked', { time: formatDateTime(progress.result.checked_at) })}{' '}
          {t(`verify.example.${progress.result.reason}`)}
        </p>
      )}
      {run.error && <p role="alert">{errorText(t, run.error)}</p>}
    </section>
  );
}

export function Verify({
  projectSlug,
  projectId,
  userId,
  repoLinked,
}: {
  projectSlug: string;
  projectId: string;
  userId: string;
  repoLinked: boolean;
}) {
  const { t } = useTranslation('onboarding');
  const client = useQueryClient();
  const readinessKey = ['runner-readiness', projectId];
  const state = useQuery(diagnosticsQuery);
  const readiness = useQuery({
    queryKey: readinessKey,
    queryFn: () =>
      api<{ runners: SetupRunner[] }>(
        `/runners/readiness?project_id=${encodeURIComponent(projectId)}`,
      ),
    enabled: !!projectId && !!userId,
    retry: false,
  });
  useServerEvent('runner', () => void client.invalidateQueries({ queryKey: readinessKey }));
  const key = `runner.${userId}.${projectId}`;
  const [selected, setSelected] = useState(() => readProgress(key, ''));
  const runners = readiness.isError ? [] : (readiness.data?.runners ?? []);
  const runner =
    runners.find((item) => item.id === selected) ??
    runners.find((item) => item.status !== 'offline') ??
    runners[0];
  const git = runner?.capabilities.tools.includes('git');
  const error = state.error ?? readiness.error;
  return (
    <div className="flex flex-col gap-3">
      {error && <p role="alert">{errorText(t, error)}</p>}
      {(state.isPending || readiness.isFetching) && <p role="status">{t('common:loading')}</p>}
      <dl className="space-y-2" aria-live="polite">
        <div>
          <dt className="font-medium">{t('verify.server')}</dt>
          <dd>{t(state.data && !state.isError ? 'verify.serverReady' : 'verify.serverUnknown')}</dd>
        </div>
        <div>
          <dt className="font-medium">{t('runner.title')}</dt>
          <dd>{t(runner ? `runners:status.${runner.status}` : 'verify.runnerMissing')}</dd>
        </div>
        <div>
          <dt className="font-medium">{t('verify.git')}</dt>
          <dd>
            {t(
              !runner || runner.status === 'offline'
                ? 'verify.gitUnknown'
                : git
                  ? 'verify.gitReady'
                  : 'verify.gitMissing',
            )}
          </dd>
        </div>
        <div>
          <dt className="font-medium">{t('verify.agent')}</dt>
          <dd>
            {!runner || runner.status === 'offline' ? (
              t('verify.agentUnknown')
            ) : !runner.capabilities.executors.length ? (
              t('verify.agentMissing')
            ) : (
              <ul>
                {runner.capabilities.executors.map((executor) => (
                  <li key={executor}>
                    {t('card:agent.names.' + executor, { defaultValue: executor })} ·{' '}
                    {t(`verify.auth.${runner.capabilities.agent_auth?.[executor] ?? 'unknown'}`)}
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </div>
      </dl>
      {runners.length > 0 && (
        <Select
          label={t('verify.selectedRunner')}
          value={runner?.id ?? ''}
          onChange={(event) => {
            setSelected(event.target.value);
            writeProgress(key, event.target.value);
          }}
        >
          {runners.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </Select>
      )}
      {runner && !runner.capabilities.tools.includes('local-example') && (
        <p className="text-sm text-muted">{t('verify.example.upgrade')}</p>
      )}
      <div className="flex flex-wrap gap-3 items-center">
        <Button
          variant="secondary"
          disabled={state.isFetching || readiness.isFetching}
          onClick={() => {
            void state.refetch();
            if (projectId && userId) void readiness.refetch();
          }}
        >
          {t('verify.title')}
        </Button>
        {projectSlug && (!runner || runner.status === 'offline') && (
          <Link
            to="/welcome/runner"
            search={{ project: projectSlug }}
            className="text-accent underline"
          >
            {t('verify.fixRunner')}
          </Link>
        )}
        <Link to="/system" className="text-accent underline">
          {t('system:open')}
        </Link>
      </div>
      {runner && (
        <Example
          key={`${projectId}:${runner.id}`}
          projectId={projectId}
          runner={runner}
          userId={userId}
        />
      )}
      <section
        className="flex flex-col items-start gap-2 border-t border-border pt-3"
        aria-label={t('verify.real.title')}
      >
        <h3 className="font-medium">{t('verify.real.title')}</h3>
        <p className="text-sm text-muted">{t('verify.real.hint')}</p>
        {projectSlug && repoLinked && (
          <Link to={`/projects/${projectSlug}`} className="text-accent underline">
            {t('verify.real.open')}
          </Link>
        )}
      </section>
    </div>
  );
}
