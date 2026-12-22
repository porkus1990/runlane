import { useConfirm } from '../components/Confirmation.tsx';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import type { PublicConnection } from '@werkbank/shared';
import { defineSection } from '../app/section.ts';
import { projectsQuery } from '../board/api.ts';
import { Field } from '../components/Field.tsx';
import { Button } from '../components/Button.tsx';
import { Select } from '../components/Select.tsx';
import { type Draft, MessagePreview } from '../components/FlowReviews.tsx';
import {
  selectedSources as boundedSources,
  connectionsKey,
  useInvalidateConnections,
} from '../components/connections/ConnectionAccount.tsx';
import { api, errorText } from '../lib/api.ts';
import { AzureReview } from '../components/connections/AzureReview.tsx';
import {
  emptySentryTarget,
  SentryTargetFields,
} from '../components/connections/SentryTargetFields.tsx';

const channels = ['slack', 'teams', 'discord'];

const providers = [
  ...boundedSources,
  'jira',
  'linear',
  'sentry',
  'notion',
  'googledrive',
  ...channels,
];
const post = <T,>(path: string, body: unknown) =>
  api<T>('/flows/' + path, { method: 'POST', body });
type Preview = {
  ref?: string;
  token: string;
  word?: boolean;
  fileChange?: boolean;
  knowledge: boolean;
  version: string;
  url: string;
  sentryChange?: 'regression' | 'increase';
  conflict: boolean;
  title: string;
  body: string;
  excerpt?: string;
  tabs?: { id: string; title: string }[];
  selectedTab?: string;
  local?: { title: string; body: string };
};
const fields = 'grid min-w-0 gap-3 sm:grid-cols-2';
function StripeHook({ id }: { id: string }) {
  const { t } = useTranslation('flows');
  const projects = useQuery(projectsQuery);
  const [signing, setSigning] = useState('');
  const [project, setProject] = useState('');
  const save = useMutation({
    mutationFn: (enable: boolean) =>
      api(
        '/stripe/' + id + '/hook',
        enable ? { method: 'POST', body: { signing, project } } : { method: 'DELETE' },
      ),
    onSuccess: () => setSigning(''),
  });
  return (
    <details>
      <summary className="cursor-pointer">{t('stripeEvents')}</summary>
      <p className="py-2 text-sm">{t('stripeNotice')}</p>
      <code className="block break-all select-all">
        {window.location.origin + '/api/stripe/' + id + '/events'}
      </code>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(true);
        }}
      >
        <fieldset className={fields} disabled={save.isPending} onChange={() => save.reset()}>
          <Select
            required
            label={t('project')}
            value={project}
            onChange={(e) => setProject(e.target.value)}
          >
            <option value="">{t('choose')}</option>
            {projects.data
              ?.filter((p) => !p.archived)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </Select>
          <Field
            label={t('stripeSigning')}
            required
            type="password"
            autoComplete="off"
            maxLength={512}
            value={signing}
            onChange={(e) => setSigning(e.target.value)}
          />
          <Button type="submit">{t('stripeEnable')}</Button>
          <Button type="button" variant="ghost" onClick={() => save.mutate(false)}>
            {t('stripeDisable')}
          </Button>
        </fieldset>
        {save.error && <p role="alert">{errorText(t, save.error)}</p>}
        {save.isSuccess && (
          <p role="status">{t(save.variables ? 'stripeEnabled' : 'stripeDisabled')}</p>
        )}
      </form>
    </details>
  );
}
function Source({ conn }: { conn: PublicConnection }) {
  const { t } = useTranslation('flows');
  const ask = useConfirm();
  const client = useQueryClient();
  const projects = useQuery(projectsQuery);
  const sentry = conn.type === 'sentry';
  const azure = conn.type === 'azure_devops';
  const [project, setProject] = useState(
    sentry ? String(conn.config['project'] ?? '') : azure ? String(conn.config['scope'] ?? '') : '',
  );
  const [key, setKey] = useState('');
  const [tab, setTab] = useState('');
  const input = { connection: conn.id, project, key, ...(tab && { tab }) };
  const preview = useMutation({
    mutationFn: (selected?: string) =>
      post<Preview>('preview', selected ? { ...input, tab: selected } : input),
  });
  const item = preview.data;
  const save = useMutation({
    mutationFn: () =>
      post<{ ref: string; slug: string }>('import', {
        ...input,
        token: item!.token,
        replace: item!.conflict,
      }),
    onSuccess: () => {
      preview.reset();
      for (const key of ['projects', 'board', 'card'])
        void client.invalidateQueries({ queryKey: [key] });
    },
  });
  const busy = preview.isPending || save.isPending;
  const failure = preview.error ?? save.error ?? projects.error;
  const target = projects.data?.find((p) => p.id === project && !p.archived);
  if (sentry && (!project || !conn.config['organization'] || !conn.config['sentryProject']))
    return <p role="alert">{t('errors.sentry_target')}</p>;
  return (
    <form
      className="grid min-w-0 gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.reset();
        preview.mutate(undefined);
      }}
    >
      <fieldset
        disabled={busy}
        className={fields}
        onChange={() => {
          save.reset();
          preview.reset();
        }}
      >
        {sentry || azure ? (
          <p>
            {t('project')} {target?.name} ·{' '}
            {String(conn.config[sentry ? 'organization' : 'tenant'])}/
            {String(conn.config[sentry ? 'sentryProject' : 'azureProject'])}
          </p>
        ) : (
          <Select
            required
            label={t('project')}
            value={project}
            onChange={(e) => setProject(e.target.value)}
          >
            <option value="">{t('choose')}</option>
            {projects.data
              ?.filter((p) => !p.archived)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </Select>
        )}
        <Field
          label={t('keys.' + conn.type)}
          required
          value={key}
          maxLength={azure ? 10 : sentry ? 20 : 180}
          inputMode={sentry || azure ? 'numeric' : undefined}
          pattern={sentry || azure ? '[1-9][0-9]*' : undefined}
          onChange={(e) => {
            setTab('');
            setKey(e.target.value);
          }}
        />
      </fieldset>
      <div>
        <Button variant="secondary" type="submit" disabled={busy || ((sentry || azure) && !target)}>
          {t('preview')}
        </Button>
      </div>
      {item && (
        <div className="grid min-w-0 gap-3 text-sm">
          {item.tabs && (
            <Select
              label={t('documentTab')}
              disabled={busy}
              value={item.selectedTab ?? ''}
              onChange={(e) => {
                const next = e.target.value;
                setTab(next);
                save.reset();
                preview.reset();
                preview.mutate(next);
              }}
            >
              {item.tabs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.title}
                </option>
              ))}
            </Select>
          )}
          <p>{t(sentry ? 'sentry.metadata' : item.knowledge ? 'private' : 'shared')}</p>
          {item.fileChange && <p role="status">{t('fileChanged')}</p>}
          {item.word && <p role="status">{t('fileSections')}</p>}
          {item.sentryChange && <p role="status">{t('sentry.' + item.sentryChange)}</p>}
          <div className="space-y-2 break-words rounded-control bg-surface-2 p-3">
            <strong>
              {item.ref} {item.title}
            </strong>
            <p className="max-h-60 overflow-auto whitespace-pre-wrap">{item.body}</p>
            {sentry && (
              <a className="underline" href={item.url} target="_blank" rel="noreferrer">
                {t('sentry.open')}
              </a>
            )}
            {item.excerpt && (
              <details>
                <summary>{t('excerpt')}</summary>
                <p className="max-h-60 overflow-auto whitespace-pre-wrap">{item.excerpt}</p>
              </details>
            )}
          </div>
          {item.local && (
            <div className="space-y-2 break-words">
              <p className="font-medium">{t('conflict')}</p>
              <strong>{item.local.title}</strong>
              <p className="max-h-44 overflow-auto whitespace-pre-wrap">{item.local.body}</p>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {item.conflict && (
              <Button variant="secondary" disabled={busy} onClick={() => preview.reset()}>
                {t('keep')}
              </Button>
            )}
            <Button
              disabled={busy}
              onClick={async () => {
                if (!item.conflict || (await ask(t('replaceConfirm')))) save.mutate();
              }}
            >
              {t(item.conflict ? 'replace' : item.ref ? 'refresh' : 'import')}
            </Button>
          </div>
        </div>
      )}
      {save.data && (
        <Link className="underline" to={'/tasks/' + save.data.slug + '/' + save.data.ref}>
          {t('open', { ref: save.data.ref })}
        </Link>
      )}
      {failure && <p role="alert">{errorText(t, failure)}</p>}
    </form>
  );
}

function Send({ conn }: { conn: PublicConnection }) {
  const client = useQueryClient();
  const { t } = useTranslation('flows');
  const [input, setInput] = useState<Record<string, string>>({});
  const invalidate = useInvalidateConnections();
  const discord = conn.type === 'discord';
  const enabled = conn.config['replies'] === true;
  const data = { connection: conn.id, ...input };
  const draft = useMutation({ mutationFn: () => post<Draft>('draft', data) });
  const submit = useMutation({
    mutationFn: () =>
      post<{ state: string; discord?: { messageId: string; runlaneUrl: string } }>('send', {
        ...data,
        hash: draft.data!.hash,
      }),
    onSuccess: () => draft.reset(),
    onError: () => draft.reset(),
    onSettled: () => client.invalidateQueries({ queryKey: pendingKey }),
  });
  const check = useMutation({
    mutationFn: () =>
      post<{ read: boolean; reply: boolean; archived: boolean; locked: boolean }>(
        'chat/' + conn.id + '/check',
        { thread: input.thread },
      ),
  });
  const toggle = useMutation({
    mutationFn: () =>
      api('/flows/chat/' + conn.id, { method: 'PATCH', body: { replies: !enabled } }),
    onSuccess: async () => {
      draft.reset();
      check.reset();
      await invalidate();
    },
  });
  const busy = draft.isPending || submit.isPending || toggle.isPending || check.isPending;
  const failure = draft.error ?? submit.error ?? check.error ?? toggle.error;
  const field = (key: string, label = key) => (
    <Field
      required
      maxLength={discord && key === 'thread' ? 20 : 180}
      {...(discord && key === 'thread' && { inputMode: 'numeric', pattern: '[1-9][0-9]{16,19}' })}
      label={t(label)}
      value={input[key] ?? ''}
      onChange={(e) => setInput({ ...input, [key]: e.target.value })}
    />
  );
  const doc = draft.data;
  const receipt = submit.data?.discord;
  return (
    <form
      className="grid min-w-0 gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (busy || (discord && !enabled)) return;
        submit.reset();
        draft.mutate();
      }}
    >
      <p className="text-sm text-muted">
        {t(discord ? 'discord.hint' : channels.includes(conn.type) ? 'chatHint' : 'trackerHint')}
      </p>
      {discord && (
        <div className="grid gap-2 text-sm">
          <p>
            {t('discord.guild')} {String(conn.config['guild'] ?? '')} · {t('channel')}{' '}
            {String(conn.config['channel'] ?? '')}
          </p>
          <p role="status">{t(enabled ? 'discord.enabled' : 'discord.disabled')}</p>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => toggle.mutate()}>
            {t(enabled ? 'discord.disable' : 'discord.enable')}
          </Button>
        </div>
      )}
      <fieldset
        disabled={busy}
        className={fields}
        onChange={() => {
          draft.reset();
          submit.reset();
          check.reset();
        }}
      >
        {field('card')}
        {conn.type === 'teams' && field('team')}
        {discord
          ? field('thread', 'discord.thread')
          : channels.includes(conn.type) && (
              <>
                {field('channel')}
                {field('thread')}
              </>
            )}
        <label className="grid min-w-0 gap-2 text-sm sm:col-span-2">
          {t('text')}
          <textarea
            className="rounded-control border border-border bg-bg p-2"
            required
            rows={3}
            maxLength={1800}
            value={input.text ?? ''}
            onChange={(e) => setInput({ ...input, text: e.target.value })}
          />
        </label>
      </fieldset>
      {discord && (
        <div className="grid gap-2 text-sm">
          <div>
            <Button
              type="button"
              variant="secondary"
              disabled={busy || !input.thread?.trim()}
              onClick={() => check.mutate()}
            >
              {t(check.isPending ? 'discord.checking' : 'discord.check')}
            </Button>
          </div>
          {check.data && (
            <div role="status">
              <p>{t(check.data.read ? 'discord.readGranted' : 'discord.readMissing')}</p>
              <p>{t(check.data.reply ? 'discord.replyGranted' : 'discord.replyMissing')}</p>
              {(check.data.archived || check.data.locked) && <p>{t('errors.discord_closed')}</p>}
            </div>
          )}
        </div>
      )}
      <div>
        <Button type="submit" variant="secondary" disabled={busy || (discord && !enabled)}>
          {t('draft')}
        </Button>
      </div>
      {doc && (
        <>
          <MessagePreview draft={doc} />
          {doc.state === 'pending' ? (
            <p>{t('errors.unknown')}</p>
          ) : doc.state === 'done' ? (
            <p>{t('done')}</p>
          ) : (
            <div>
              <Button
                type="button"
                disabled={busy || (discord && !enabled)}
                onClick={() => submit.mutate()}
              >
                {t(doc.review ? 'request' : 'send')}
              </Button>
            </div>
          )}
        </>
      )}
      {submit.data && <p role="status">{t(submit.data.state)}</p>}
      {receipt && (
        <p>
          {t('discord.messageId')} {receipt.messageId} ·{' '}
          <a className="underline" href={receipt.runlaneUrl}>
            {t('discord.runlane')}
          </a>
        </p>
      )}
      {failure && <p role="alert">{errorText(t, failure)}</p>}
    </form>
  );
}

function Add() {
  const { t } = useTranslation('flows');
  const [type, setType] = useState('linear');
  const [name, setName] = useState('');
  const [secret, setSecret] = useState('');
  const [email, setEmail] = useState('');
  const [tenant, setTenant] = useState('');
  const [scope, setScope] = useState('');
  const [discordTarget, setDiscordTarget] = useState({ project: '', guild: '', channel: '' });
  const [sentryTarget, setSentryTarget] = useState(emptySentryTarget);
  const azure = type === 'azure_devops';
  const [azureTarget, setAzureTarget] = useState({
    access: 'work_items',
    tenant: '',
    azureProject: '',
    scope: '',
    repository: '',
    sample: '',
  });
  const azureRepo = ['repos', 'pipelines'].includes(azureTarget.access);
  const projects = useQuery({ ...projectsQuery, enabled: type === 'discord' || azure });
  const emailRequired = ['jira', 'confluence', 'zendesk'].includes(type);
  const targetRequired = emailRequired || type === 'freshdesk' || type === 'hubspot';
  const bounded = boundedSources.includes(type);
  const invalidate = useInvalidateConnections();
  const add = useMutation({
    mutationFn: () =>
      channels.includes(type)
        ? post('chat', { type, name, secret, ...(type === 'discord' && { target: discordTarget }) })
        : api('/connections', {
            method: 'POST',
            body: {
              type,
              name,
              secret,
              config: {
                ...(bounded && !azure && { scope }),
                ...(azure && {
                  access: azureTarget.access,
                  tenant: azureTarget.tenant,
                  azureProject: azureTarget.azureProject,
                  scope: azureTarget.scope,
                  ...(azureRepo
                    ? { repository: azureTarget.repository }
                    : { sample: azureTarget.sample }),
                }),
                ...(emailRequired && { email }),
                ...(targetRequired && { tenant }),
                ...(type === 'sentry' && sentryTarget),
              },
            },
          }),
    onSuccess: () => {
      setSecret('');
      setName('');
      void invalidate();
    },
  });
  return (
    <details>
      <summary className="cursor-pointer py-2 font-medium">{t('add')}</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          add.mutate();
        }}
      >
        <fieldset disabled={add.isPending} className={fields} onChange={() => add.reset()}>
          <Select
            label={t('provider')}
            value={type}
            onChange={(e) => {
              setSecret('');
              setEmail('');
              setScope('');
              setTenant('');
              setDiscordTarget({ project: '', guild: '', channel: '' });
              setSentryTarget(emptySentryTarget);
              setType(e.target.value);
            }}
          >
            {providers.map((p) => (
              <option key={p} value={p}>
                {t('names.' + p)}
              </option>
            ))}
          </Select>
          <Field
            required
            label={t('name')}
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {emailRequired && (
            <Field
              required
              label={t('email')}
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          )}
          {targetRequired && (
            <Field
              required
              label={t(['jira', 'confluence'].includes(type) ? 'tenant' : 'providerTenant')}
              value={tenant}
              onChange={(e) => setTenant(e.target.value)}
            />
          )}
          {bounded && !azure && (
            <Field
              required
              label={t('scope.' + type)}
              maxLength={120}
              value={scope}
              onChange={(e) => setScope(e.target.value)}
            />
          )}
          {azure && (
            <>
              <Select
                label={t('azure.access')}
                value={azureTarget.access}
                onChange={(e) => {
                  setSecret('');
                  setAzureTarget({ ...azureTarget, access: e.target.value });
                }}
              >
                {['work_items', 'repos', 'pipelines', 'comments'].map((mode) => (
                  <option key={mode} value={mode}>
                    {t('azure.' + mode)}
                  </option>
                ))}
              </Select>
              <Field
                required
                label={t('azure.organization')}
                maxLength={51}
                value={azureTarget.tenant}
                onChange={(e) => setAzureTarget({ ...azureTarget, tenant: e.target.value })}
              />
              <Field
                required
                label={t('azure.project')}
                maxLength={64}
                value={azureTarget.azureProject}
                onChange={(e) => setAzureTarget({ ...azureTarget, azureProject: e.target.value })}
              />
              <Select
                required
                label={t('project')}
                value={azureTarget.scope}
                onChange={(e) => setAzureTarget({ ...azureTarget, scope: e.target.value })}
              >
                <option value="">{t('choose')}</option>
                {projects.data
                  ?.filter((p) => !p.archived)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </Select>
              {projects.isLoading && <p role="status">{t('common:loading')}</p>}
              {projects.error && <p role="alert">{errorText(t, projects.error)}</p>}
              <Field
                required
                label={t(azureRepo ? 'azure.repository' : 'azure.sample')}
                maxLength={azureRepo ? 36 : 10}
                {...(!azureRepo && { inputMode: 'numeric' as const, pattern: '[1-9][0-9]{0,9}' })}
                value={azureRepo ? azureTarget.repository : azureTarget.sample}
                onChange={(e) =>
                  setAzureTarget({
                    ...azureTarget,
                    [azureRepo ? 'repository' : 'sample']: e.target.value,
                  })
                }
              />
              <p className="text-sm text-muted sm:col-span-2">
                {t('azure.permissions.' + azureTarget.access)}
              </p>
            </>
          )}
          {type === 'sentry' && (
            <SentryTargetFields
              target={sentryTarget}
              change={(field, value) => setSentryTarget({ ...sentryTarget, [field]: value })}
            />
          )}
          {type === 'discord' && (
            <>
              <Select
                required
                label={t('project')}
                value={discordTarget.project}
                onChange={(e) => setDiscordTarget({ ...discordTarget, project: e.target.value })}
              >
                <option value="">{t('choose')}</option>
                {projects.data
                  ?.filter((p) => !p.archived)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </Select>
              {(['guild', 'channel'] as const).map((key) => (
                <Field
                  key={key}
                  required
                  label={t(key === 'guild' ? 'discord.guild' : key)}
                  inputMode="numeric"
                  pattern="[1-9][0-9]{16,19}"
                  value={discordTarget[key]}
                  onChange={(e) => setDiscordTarget({ ...discordTarget, [key]: e.target.value })}
                />
              ))}
              {projects.isLoading && <p role="status">{t('discord.loadingProjects')}</p>}
              {projects.error && <p role="alert">{errorText(t, projects.error)}</p>}
            </>
          )}
          <Field
            required
            label={t('secret')}
            type="password"
            autoComplete="off"
            minLength={8}
            maxLength={4096}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
          />
          <div className="self-end">
            <Button type="submit">{t('save')}</Button>
          </div>
          <p className="text-sm text-muted sm:col-span-2">
            {bounded && !azure && t('readOnly') + ' '}
            {t('access.' + type)}
          </p>
        </fieldset>
        {add.error && <p role="alert">{errorText(t, add.error)}</p>}
        {add.isSuccess && <p role="status">{t('saved')}</p>}
      </form>
    </details>
  );
}
const pendingKey = ['flow-pending'];
type PendingDelivery = {
  operation: string;
  target: string;
  time: string;
  ref: string;
  role: 'owner';
  state: 'unknown';
  check: boolean;
  legacy: boolean;
};
type Reconciliation = { operation: string } & (
  { check: true } | { performed: boolean; reason: string }
);

function PendingDeliveryRow({
  item,
  submit,
  busy,
}: {
  item: PendingDelivery;
  submit: (decision: Reconciliation) => void;
  busy: boolean;
}) {
  const { t } = useTranslation('flows');
  const ask = useConfirm();
  const [reason, setReason] = useState('');
  return (
    <div className="grid gap-2 break-words rounded-control bg-surface-2 p-3">
      <strong>
        {item.ref} · {item.target}
      </strong>
      <time dateTime={item.time}>{new Date(item.time).toLocaleString()}</time>
      <p>{t('reconciliationOwner')}</p>
      {item.check && (
        <div>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => submit({ operation: item.operation, check: true })}
          >
            {t('checkProviderReceipt')}
          </Button>
        </div>
      )}
      <Field
        label={t('reconciliationReason')}
        maxLength={500}
        value={reason}
        onChange={(event) => setReason(event.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        {(item.legacy ? [true, false] : [true]).map((performed) => (
          <Button
            variant="secondary"
            key={String(performed)}
            disabled={busy || reason.trim().length < 8}
            onClick={async () => {
              if (await ask(t('checked'))) submit({ operation: item.operation, performed, reason });
            }}
          >
            {t(performed ? 'performed' : 'unperformed')}
          </Button>
        ))}
      </div>
    </div>
  );
}

function Unconfirmed() {
  const { t } = useTranslation('flows');
  const items = useQuery({
    queryKey: pendingKey,
    queryFn: () => api<PendingDelivery[]>('/flows/pending'),
  });
  const reconcile = useMutation({
    mutationFn: (body: Reconciliation) => post<{ state: string }>('reconcile', body),
    onSettled: () => items.refetch(),
  });
  if (items.error) return <p role="alert">{errorText(t, items.error)}</p>;
  if (!items.data?.length)
    return reconcile.data ? <p role="status">{t(reconcile.data.state)}</p> : null;
  return (
    <div className="grid gap-3">
      <strong>{t('uncertain')}</strong>
      <p>{t('errors.unknown')}</p>
      {items.data.map((item) => (
        <PendingDeliveryRow
          key={item.operation}
          item={item}
          busy={reconcile.isPending}
          submit={reconcile.mutate}
        />
      ))}
      {reconcile.error && <p role="alert">{errorText(t, reconcile.error)}</p>}
    </div>
  );
}
function Flows() {
  const { t } = useTranslation('flows');
  const ask = useConfirm();
  const invalidate = useInvalidateConnections();
  const [id, setId] = useState('');
  const list = useQuery({
    queryKey: connectionsKey,
    queryFn: () => api<{ connections: PublicConnection[] }>('/connections'),
  });
  const choices =
    list.data?.connections.filter(
      (c) =>
        providers.includes(c.type) ||
        (c.type === 'microsoft_graph' &&
          ((c.config['service'] === 'drive' && c.scopes.includes('Files.Read')) ||
            (c.config['service'] === 'sharepoint' && c.scopes.includes('Sites.Selected')))) ||
        (c.type === 'google' &&
          c.scopes.includes('https://www.googleapis.com/auth/drive.readonly')),
    ) ?? [];
  const conn = choices.find((c) => c.id === id);
  const remove = useMutation({
    mutationFn: () => api('/flows/chat/' + id, { method: 'DELETE' }),
    onSuccess: () => {
      setId('');
      void invalidate();
    },
  });
  return (
    <>
      <p className="text-sm text-muted">{t('intro')}</p>
      <Unconfirmed />
      <Add />
      {!!choices.length && (
        <Select label={t('account')} value={conn?.id ?? ''} onChange={(e) => setId(e.target.value)}>
          <option value="">{t('choose')}</option>
          {choices.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} · {t('names.' + c.type)}
            </option>
          ))}
        </Select>
      )}
      {conn && (
        <div className="grid gap-4" key={conn.id}>
          {boundedSources.includes(conn.type) && conn.type !== 'azure_devops' && (
            <p className="text-sm">
              {t('readOnly')} · {t('scope.' + conn.type)} {String(conn.config['scope'] ?? '')}
            </p>
          )}
          {conn.type === 'microsoft_graph' && (
            <p className="text-sm break-all">
              {t('fileHint')}{' '}
              {conn.config['service'] === 'sharepoint' &&
                [String(conn.config['site_id']), String(conn.config['drive_id'])].join(' · ')}
            </p>
          )}
          {conn.type === 'stripe' && <StripeHook id={conn.id} />}
          {conn.type === 'azure_devops' ? (
            <>
              <p>
                {String(conn.config['tenant'])} / {String(conn.config['azureProject'])}
                {' · '}
                {t('azure.' + String(conn.config['access']))}
              </p>
              {conn.config['access'] === 'work_items' && (
                <>
                  <Source key={JSON.stringify(conn.config)} conn={conn} />
                  <AzureReview connection={conn} connections={choices} />
                </>
              )}
            </>
          ) : (
            !channels.includes(conn.type) && <Source conn={conn} />
          )}
          {[...channels, 'jira', 'linear'].includes(conn.type) && (
            <details open={channels.includes(conn.type)}>
              <summary className="cursor-pointer py-2 font-medium">{t('outgoing')}</summary>
              <Send conn={conn} />
            </details>
          )}
          {channels.includes(conn.type) && (
            <div>
              <Button
                variant="ghost"
                disabled={remove.isPending}
                onClick={async () => {
                  if (await ask(t('disconnectConfirm'))) remove.mutate();
                }}
              >
                {t('disconnect')}
              </Button>
            </div>
          )}
        </div>
      )}
      {(list.error || remove.error) && (
        <p role="alert">{errorText(t, list.error ?? remove.error)}</p>
      )}
    </>
  );
}
export default defineSection({
  titleKey: 'flows:title',
  order: 23,
  ownerOnly: true,
  component: Flows,
});
