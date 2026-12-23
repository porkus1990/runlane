import { useConfirm } from '../Confirmation.tsx';
import { BOUNDED_SOURCES } from '@runlane/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PublicConnection } from '@runlane/shared';
import { Button } from '../Button.tsx';
import { Field } from '../Field.tsx';
import { RunScope } from './RunScope.tsx';
import { formatDateTime } from '../../i18n/format.ts';
import { api, errorText } from '../../lib/api.ts';

/** Local shim for the server's check result (docs/handoff/1.3.md). */
interface LastCheck {
  code: string;
  repository?: string;
  status?: number;
  missing: { permission: string; needed: string; granted: string }[];
  warnings?: string[];
}

export const workspaceProviderTypes = [
  'linear',
  'sentry',
  'n8n',
  'googledrive',
  'notion',
  'jira',
] as const;
export const selectedSources = BOUNDED_SOURCES;
/** Secrets of these providers can be handed to runners, so their scope is configurable (HW-3). */
const runnerSecrets = ['github', 'gitea', 'gitlab', 'anthropic', 'openai'];
const accountProfiles = [
  ...selectedSources,
  'github',
  'gitea',
  'gitlab',
  'anthropic',
  'openai',
  'google',
  ...workspaceProviderTypes,
];

export function ConnectionAccess({
  type,
  allowsAzureComment,
}: {
  type: string;
  allowsAzureComment?: boolean;
}) {
  const { t } = useTranslation('connections');
  if (!accountProfiles.includes(type)) return null;
  return (
    <dl className="space-y-1 text-sm">
      <div>
        <dt className="inline font-medium">{t('access.read')} · </dt>
        <dd className="inline">
          {selectedSources.includes(type) ? t('flows:access.' + type) : t(`access.reads.${type}`)}
        </dd>
      </div>
      <div>
        <dt className="inline font-medium">{t('access.write')} · </dt>
        <dd className="inline">
          {allowsAzureComment
            ? t('flows:azure.permissions.comments')
            : t(`access.writes.${type}`, { defaultValue: t('access.noWrite') })}
        </dd>
      </div>
    </dl>
  );
}

export function ConnectionDetails({ connection }: { connection: PublicConnection }) {
  const { t } = useTranslation('connections');
  const config = connection.config;
  const check = config['last_check'] as LastCheck | undefined;
  const readOnly =
    selectedSources.includes(connection.type) ||
    workspaceProviderTypes.some((type) => type === connection.type);
  const target = [
    config['tenant'],
    ...(connection.type === 'azure_devops' ? [config['azureProject']] : []),
    config['scope'],
    config['email'],
    config['base_url'],
    config['repository'],
  ]
    .filter((value): value is string => typeof value === 'string' && value !== '')
    .join(' · ');
  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm">
      {target && <p className="wrap-anywhere">{t('access.target', { target })}</p>}
      <ConnectionAccess
        type={connection.type}
        allowsAzureComment={connection.type === 'azure_devops' && config['access'] === 'comments'}
      />
      {connection.scopes.length > 0 && (
        <p className="wrap-anywhere">
          {t('access.scopes', { scopes: connection.scopes.join(', ') })}
        </p>
      )}
      <p className="text-muted">
        {connection.last_checked_at
          ? t('access.checked', { time: formatDateTime(connection.last_checked_at) })
          : t('access.unchecked')}
      </p>
      {check && (
        <div role="status">
          {check.code === 'ok' && connection.type === 'openai' ? (
            <p>{t('check.models')}</p>
          ) : check.code === 'ok' && readOnly ? (
            <p>{t('access.readVerified')}</p>
          ) : (
            <CheckReport check={check} />
          )}
          {[
            'invalid_token',
            'forbidden',
            'unreachable',
            'missing_permissions',
            'repository_not_found',
            'unexpected',
          ].includes(check.code) && <p className="text-muted">{t(`repair.${check.code}`)}</p>}
        </div>
      )}
    </div>
  );
}

export const connectionsKey = ['connections'];

export function useInvalidateConnections() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: connectionsKey });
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

export function ConnectionAccount({
  connection,
  checkable,
  allowReplace = true,
}: {
  connection: PublicConnection;
  checkable: boolean;
  allowReplace?: boolean;
}) {
  const { t } = useTranslation('connections');
  const ask = useConfirm();
  const invalidate = useInvalidateConnections();
  const [replacing, setReplacing] = useState(false);
  const [secret, setSecret] = useState('');
  const path = `/connections/${connection.id}`;
  const check = useMutation({
    mutationFn: () => api(`${path}/check`, { method: 'POST' }),
    onMutate: (): void => {
      replace.reset();
    },
    onSettled: invalidate,
  });
  const replace = useMutation({
    mutationFn: () => api(path, { method: 'PATCH', body: { secret } }),
    onMutate: (): void => {
      check.reset();
    },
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
  const pending = check.isPending || replace.isPending || remove.isPending;
  const error = check.error ?? replace.error ?? remove.error;

  return (
    <li
      aria-label={connection.name}
      className="min-w-0 flex flex-col gap-2 rounded-control border border-border p-3"
    >
      <div className="flex flex-wrap items-baseline gap-x-3">
        <span className="font-medium wrap-anywhere">{connection.name}</span>
        <span className="text-sm text-muted">
          {t(`types.${connection.type}`, { defaultValue: connection.type })}
        </span>
        <code className="text-sm break-all">{connection.secret_hint}</code>
        <span role="status" className="ml-auto text-sm">
          {t(`status.${connection.status}`)}
        </span>
      </div>
      {connection.type === 'openai' && (
        <p className="text-sm text-muted">
          {t(connection.config['use_for_runs'] === 'all' ? 'form.apiRuns' : 'form.checkOnly')}
        </p>
      )}
      <ConnectionDetails connection={connection} />
      {runnerSecrets.includes(connection.type) && (
        <RunScope
          key={JSON.stringify(connection.config)}
          connection={connection}
          onSaved={invalidate}
        />
      )}
      {error && <p role="alert">{errorText(t, error)}</p>}
      {replacing && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!pending) replace.mutate();
          }}
        >
          <Field
            label={t('form.newSecret')}
            type="password"
            autoComplete="new-password"
            required
            minLength={8}
            maxLength={4096}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
          />
          <Button type="submit" disabled={pending}>
            {t('form.save')}
          </Button>
        </form>
      )}
      <div className="flex flex-wrap gap-2">
        {checkable && (
          <Button variant="secondary" disabled={pending} onClick={() => check.mutate()}>
            {t(check.isPending ? 'actions.checking' : 'actions.check')}
          </Button>
        )}
        {allowReplace && (
          <Button
            variant="ghost"
            disabled={pending}
            aria-expanded={replacing}
            onClick={() => {
              setSecret('');
              replace.reset();
              setReplacing(!replacing);
            }}
          >
            {t(replacing ? 'actions.cancel' : 'actions.replace')}
          </Button>
        )}
        <Button
          variant="ghost"
          disabled={pending}
          onClick={async () => {
            if (await ask(t('actions.confirmDelete', { name: connection.name }))) remove.mutate();
          }}
        >
          {t('actions.delete')}
        </Button>
      </div>
    </li>
  );
}
