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
  connectionsKey,
  useInvalidateConnections,
} from '../components/connections/ConnectionAccount.tsx';
import { api, errorText } from '../lib/api.ts';

const channels = ['slack', 'teams'];
const providers = ['jira', 'linear', 'sentry', 'notion', 'googledrive', ...channels];
const post = <T,>(path: string, body: unknown) =>
  api<T>('/flows/' + path, { method: 'POST', body });
type Preview = {
  ref?: string;
  token: string;
  knowledge: boolean;
  version: string;
  conflict: boolean;
  title: string;
  body: string;
  excerpt?: string;
  local?: { title: string; body: string };
};
const fields = 'grid min-w-0 gap-3 sm:grid-cols-2';
function Source({ conn }: { conn: PublicConnection }) {
  const { t } = useTranslation('flows');
  const client = useQueryClient();
  const projects = useQuery(projectsQuery);
  const [project, setProject] = useState('');
  const [key, setKey] = useState('');
  const input = { connection: conn.id, project, key };
  const preview = useMutation({ mutationFn: () => post<Preview>('preview', input) });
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
  return (
    <form
      className="grid min-w-0 gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.reset();
        preview.mutate();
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
          label={t('keys.' + conn.type)}
          required
          value={key}
          maxLength={180}
          onChange={(e) => setKey(e.target.value)}
        />
      </fieldset>
      <div>
        <Button variant="secondary" type="submit" disabled={busy}>
          {t('preview')}
        </Button>
      </div>
      {item && (
        <div className="grid min-w-0 gap-3 text-sm">
          <p>{t(item.knowledge ? 'private' : 'shared')}</p>
          <div className="space-y-2 break-words rounded-control bg-surface-2 p-3">
            <strong>
              {item.ref} {item.title}
            </strong>
            <p className="max-h-60 overflow-auto whitespace-pre-wrap">{item.body}</p>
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
              onClick={() => {
                if (!item.conflict || confirm(t('replaceConfirm'))) save.mutate();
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
  const data = { connection: conn.id, ...input };
  const draft = useMutation({ mutationFn: () => post<Draft>('draft', data) });
  const submit = useMutation({
    mutationFn: (performed?: boolean) =>
      performed === undefined
        ? post<{ state: string }>('send', { ...data, hash: draft.data!.hash })
        : post<{ state: string }>('reconcile', { operation: draft.data!.operation, performed }),
    onSuccess: () => draft.reset(),
    onError: () => draft.reset(),
    onSettled: () => client.invalidateQueries({ queryKey: pendingKey }),
  });
  const busy = draft.isPending || submit.isPending;
  const failure = draft.error ?? submit.error;
  const field = (key: string) => (
    <Field
      required
      maxLength={180}
      label={t(key)}
      value={input[key] ?? ''}
      onChange={(e) => setInput({ ...input, [key]: e.target.value })}
    />
  );
  const doc = draft.data;
  return (
    <form
      className="grid min-w-0 gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit.reset();
        draft.mutate();
      }}
    >
      <p className="text-sm text-muted">
        {t(channels.includes(conn.type) ? 'chatHint' : 'trackerHint')}
      </p>
      <fieldset
        disabled={busy}
        className={fields}
        onChange={() => {
          draft.reset();
          submit.reset();
        }}
      >
        {field('card')}
        {conn.type === 'teams' && field('team')}
        {channels.includes(conn.type) && (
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
      <div>
        <Button type="submit" variant="secondary" disabled={busy}>
          {t('draft')}
        </Button>
      </div>
      {doc && (
        <>
          <MessagePreview draft={doc} />
          {doc.state === 'pending' ? (
            <>
              <p>{t('errors.unknown')}</p>
              <div className="flex flex-wrap gap-2">
                {[true, false].map((done) => (
                  <Button
                    key={String(done)}
                    disabled={busy}
                    variant="secondary"
                    onClick={() => {
                      if (confirm(t('checked'))) submit.mutate(done);
                    }}
                  >
                    {t(done ? 'performed' : 'unperformed')}
                  </Button>
                ))}
              </div>
            </>
          ) : doc.state === 'done' ? (
            <p>{t('done')}</p>
          ) : (
            <div>
              <Button disabled={busy} onClick={() => submit.mutate(undefined)}>
                {t(doc.review ? 'request' : 'send')}
              </Button>
            </div>
          )}
        </>
      )}
      {submit.data && <p role="status">{t(submit.data.state)}</p>}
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
  const invalidate = useInvalidateConnections();
  const add = useMutation({
    mutationFn: () =>
      channels.includes(type)
        ? post('chat', { type, name, secret })
        : api('/connections', {
            method: 'POST',
            body: { type, name, secret, config: type === 'jira' ? { email, tenant } : {} },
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
          {type === 'jira' && (
            <>
              <Field
                required
                label={t('email')}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              <Field
                required
                label={t('tenant')}
                value={tenant}
                onChange={(e) => setTenant(e.target.value)}
              />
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
          <p className="text-sm text-muted sm:col-span-2">{t('access.' + type)}</p>
        </fieldset>
        {add.error && <p role="alert">{errorText(t, add.error)}</p>}
        {add.isSuccess && <p role="status">{t('saved')}</p>}
      </form>
    </details>
  );
}
const pendingKey = ['flow-pending'];
function Unconfirmed() {
  const { t } = useTranslation('flows');
  const items = useQuery({
    queryKey: pendingKey,
    queryFn: () =>
      api<{ operation: string; target: string; time: string; ref: string }[]>('/flows/pending'),
  });
  const reconcile = useMutation({
    mutationFn: (body: { operation: string; performed: boolean }) => post('reconcile', body),
    onSettled: () => items.refetch(),
  });
  if (items.error) return <p role="alert">{errorText(t, items.error)}</p>;
  if (!items.data?.length) return null;
  return (
    <div className="grid gap-3">
      <strong>{t('uncertain')}</strong>
      <p>{t('errors.unknown')}</p>
      {items.data.map((item) => (
        <div
          key={item.operation}
          className="grid gap-2 break-words rounded-control bg-surface-2 p-3"
        >
          <strong>
            {item.ref} · {item.target}
          </strong>
          <time dateTime={item.time}>{new Date(item.time).toLocaleString()}</time>
          <div className="flex flex-wrap gap-2">
            {[true, false].map((done) => (
              <Button
                variant="secondary"
                key={String(done)}
                disabled={reconcile.isPending}
                onClick={() => {
                  if (confirm(t('checked')))
                    reconcile.mutate({ operation: item.operation, performed: done });
                }}
              >
                {t(done ? 'performed' : 'unperformed')}
              </Button>
            ))}
          </div>
        </div>
      ))}
      {reconcile.error && <p role="alert">{errorText(t, reconcile.error)}</p>}
    </div>
  );
}
function Flows() {
  const { t } = useTranslation('flows');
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
          {!channels.includes(conn.type) && <Source conn={conn} />}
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
                onClick={() => {
                  if (confirm(t('disconnectConfirm'))) remove.mutate();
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
