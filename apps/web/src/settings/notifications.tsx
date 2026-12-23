/** Notifications: which events, and over Web Push, ntfy and e-mail (AP 3.5). */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { api, errorText } from '../lib/api.ts';
import {
  currentSubscription,
  deviceId,
  deviceLabel,
  pushSupported,
  subscribe,
} from '../lib/push.ts';

const queryKey = ['notifications'];
const EVENTS = ['waiting', 'done', 'failed'] as const;
const SECURITY = ['starttls', 'tls', 'none'] as const;

interface State {
  events: Record<(typeof EVENTS)[number], boolean>;
  ntfy: { enabled: boolean; url: string; topic: string };
  email: {
    enabled: boolean;
    host: string;
    port: number;
    security: (typeof SECURITY)[number];
    user: string;
    from: string;
    to: string;
  };
  has_ntfy_token: boolean;
  has_email_password: boolean;
  public_url: string;
  push: { devices: { id: string; label: string; created_at: string }[] };
}

interface TestResult {
  channel: 'push' | 'ntfy' | 'email';
  ok: boolean;
  error?: string;
}

function Check({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3">
      <input
        type="checkbox"
        className="size-5 accent-(--accent)"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}

function Devices({ push }: { push: State['push'] }) {
  const { t } = useTranslation('notifications');
  const client = useQueryClient();
  const supported = pushSupported();
  const mine = useQuery({
    queryKey: ['push-device'],
    enabled: supported,
    queryFn: async () => {
      const subscription = await currentSubscription();
      return subscription ? deviceId(subscription.endpoint) : null;
    },
  });
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey }),
      client.invalidateQueries({ queryKey: ['push-device'] }),
    ]);
  const [denied, setDenied] = useState(false);
  const add = useMutation({
    mutationFn: async () => {
      const subscription = await subscribe(
        async () =>
          (await api<{ public_key: string }>('/notifications/push/key', { method: 'POST' }))
            .public_key,
      );
      setDenied(!subscription);
      if (!subscription) return;
      const { endpoint, keys } = subscription.toJSON();
      await api('/notifications/push', {
        method: 'POST',
        body: { subscription: { endpoint, keys }, label: deviceLabel(navigator.userAgent) },
      });
    },
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      await api(`/notifications/push/${id}`, { method: 'DELETE' });
      if (id === mine.data) await (await currentSubscription())?.unsubscribe();
    },
    onSettled: refresh,
  });
  const active = push.devices.some((d) => d.id === mine.data);
  const error = add.error ?? remove.error;

  return (
    <div className="flex flex-col gap-2 border-t border-border pt-3">
      <h3 className="font-medium">{t('push.title')}</h3>
      <p className="text-sm text-muted">{t(supported ? 'push.hint' : 'push.unsupported')}</p>
      {supported && !active && (
        <Button className="self-start" disabled={add.isPending} onClick={() => add.mutate()}>
          {t('push.add')}
        </Button>
      )}
      {denied && <p role="alert">{t('push.denied')}</p>}
      {error && <p role="alert">{errorText(t, error)}</p>}
      <ul className="flex flex-col gap-2">
        {push.devices.map((device) => (
          <li
            key={device.id}
            aria-label={device.label}
            className="flex flex-wrap items-center gap-3 rounded-control border border-border p-3"
          >
            <span className="min-w-0 flex-1">
              {device.label}
              {device.id === mine.data && ` · ${t('push.this')}`}
            </span>
            <Button variant="secondary" onClick={() => remove.mutate(device.id)}>
              {t('push.remove')}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Form({ state }: { state: State }) {
  const { t } = useTranslation('notifications');
  const client = useQueryClient();
  const [events, setEvents] = useState(state.events);
  const [ntfy, setNtfy] = useState(state.ntfy);
  const [email, setEmail] = useState(state.email);
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api<State>('/notifications', {
        method: 'PUT',
        body: {
          events,
          ntfy,
          email,
          ...(token ? { ntfy_token: token } : {}),
          ...(password ? { email_password: password } : {}),
        },
      }),
    onSuccess: (next) => {
      setToken('');
      setPassword('');
      client.setQueryData(queryKey, next);
    },
  });
  const test = useMutation({
    mutationFn: () => api<{ results: TestResult[] }>('/notifications/test', { method: 'POST' }),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    test.reset();
    save.mutate();
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3 border-t border-border pt-3">
      <fieldset>
        <legend className="font-medium">{t('events.title')}</legend>
        {EVENTS.map((name) => (
          <Check
            key={name}
            label={t(`events.${name}`)}
            checked={events[name]}
            onChange={(checked) => setEvents({ ...events, [name]: checked })}
          />
        ))}
      </fieldset>

      <fieldset className="flex flex-col gap-3">
        <legend className="font-medium">{t('ntfy.title')}</legend>
        <Check
          label={t('ntfy.enabled')}
          checked={ntfy.enabled}
          onChange={(enabled) => setNtfy({ ...ntfy, enabled })}
        />
        {ntfy.enabled && (
          <>
            <Field
              label={t('ntfy.url')}
              type="url"
              required
              value={ntfy.url}
              onChange={(e) => setNtfy({ ...ntfy, url: e.target.value })}
            />
            <Field
              label={t('ntfy.topic')}
              hint={t('ntfy.topicHint')}
              required
              pattern="[\-_A-Za-z0-9]{1,64}"
              value={ntfy.topic}
              onChange={(e) => setNtfy({ ...ntfy, topic: e.target.value })}
            />
            <Field
              label={t('ntfy.token')}
              hint={t(state.has_ntfy_token ? 'stored' : 'ntfy.tokenHint')}
              type="password"
              autoComplete="off"
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
          </>
        )}
      </fieldset>

      <fieldset className="flex flex-col gap-3">
        <legend className="font-medium">{t('email.title')}</legend>
        <Check
          label={t('email.enabled')}
          checked={email.enabled}
          onChange={(enabled) => setEmail({ ...email, enabled })}
        />
        {email.enabled && (
          <>
            <Field
              label={t('email.host')}
              required
              value={email.host}
              onChange={(e) => setEmail({ ...email, host: e.target.value.trim() })}
            />
            <Field
              label={t('email.port')}
              type="number"
              min={1}
              max={65535}
              required
              value={email.port}
              onChange={(e) => setEmail({ ...email, port: Number(e.target.value) })}
            />
            <label className="flex flex-col gap-1.5 text-sm font-medium">
              {t('email.security')}
              <select
                className="min-h-11 rounded-control border border-border bg-bg px-3 text-base font-normal"
                value={email.security}
                onChange={(e) =>
                  setEmail({ ...email, security: e.target.value as State['email']['security'] })
                }
              >
                {SECURITY.map((value) => (
                  <option key={value} value={value}>
                    {t(`email.securities.${value}`)}
                  </option>
                ))}
              </select>
            </label>
            <Field
              label={t('email.user')}
              autoComplete="off"
              value={email.user}
              onChange={(e) => setEmail({ ...email, user: e.target.value })}
            />
            <Field
              label={t('email.password')}
              hint={state.has_email_password ? t('stored') : undefined}
              type="password"
              autoComplete="off"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <Field
              label={t('email.from')}
              type="email"
              required
              value={email.from}
              onChange={(e) => setEmail({ ...email, from: e.target.value })}
            />
            <Field
              label={t('email.to')}
              type="email"
              required
              value={email.to}
              onChange={(e) => setEmail({ ...email, to: e.target.value })}
            />
          </>
        )}
      </fieldset>

      {save.error && <p role="alert">{errorText(t, save.error)}</p>}
      {test.error && <p role="alert">{errorText(t, test.error)}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={save.isPending}>
          {t('save')}
        </Button>
        <Button variant="secondary" disabled={test.isPending} onClick={() => test.mutate()}>
          {t('test.send')}
        </Button>
        {save.isSuccess && <span role="status">{t('saved')}</span>}
      </div>
      {test.data && (
        <ul role="status" className="text-sm">
          {test.data.results.length === 0 && <li>{t('test.none')}</li>}
          {test.data.results.map((result) => (
            <li key={result.channel}>
              {t(`channel.${result.channel}`)}: {result.ok ? t('test.ok') : result.error}
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}

interface Deliveries {
  last_24h: Record<'pending' | 'sent' | 'failed' | 'dead', number>;
  problems: {
    id: string;
    created_at: string;
    channel: TestResult['channel'];
    event_kind: string;
    status: 'failed' | 'dead';
    attempts: number;
    error_code: string | null;
  }[];
}

/** Delivery overview (HA-4): counts of the last 24 hours and the newest problems, with retry. */
function DeliveryOverview() {
  const { t } = useTranslation('notifications');
  const client = useQueryClient();
  const key = ['notification-deliveries'];
  const data = useQuery({
    queryKey: key,
    queryFn: () => api<Deliveries>('/notifications/deliveries'),
    refetchInterval: 30_000,
  });
  const retry = useMutation({
    mutationFn: (id: string) => api(`/notifications/deliveries/${id}/retry`, { method: 'POST' }),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
  // Without the right to see the log (not the owner) nothing is shown.
  if (data.error) return null;
  if (!data.data) return null;
  const { last_24h: counts, problems } = data.data;
  return (
    <section
      aria-labelledby="delivery-title"
      className="flex flex-col gap-2 border-t border-border pt-3"
    >
      <h3 id="delivery-title" className="font-medium">
        {t('delivery.title')}
      </h3>
      <p className="text-sm text-muted">{t('delivery.hint')}</p>
      <dl className="grid grid-cols-3 gap-3 text-sm">
        <div>
          <dt>{t('delivery.sent')}</dt>
          <dd>{counts.sent}</dd>
        </div>
        <div>
          <dt>{t('delivery.failed')}</dt>
          <dd>{counts.failed + counts.dead}</dd>
        </div>
        <div>
          <dt>{t('delivery.pending')}</dt>
          <dd>{counts.pending}</dd>
        </div>
      </dl>
      {problems.length === 0 && <p className="text-sm text-muted">{t('delivery.none')}</p>}
      {retry.error && <p role="alert">{errorText(t, retry.error)}</p>}
      {retry.isSuccess && <p role="status">{t('delivery.retried')}</p>}
      <ul className="flex flex-col gap-2">
        {problems.map((row) => (
          <li
            key={row.id}
            className="flex flex-wrap items-center gap-3 rounded-control border border-border p-3"
          >
            <span className="min-w-0 flex-1 text-sm">
              {t(`channel.${row.channel}`)} · {t(`delivery.kind.${row.event_kind}`)} ·{' '}
              {t(`delivery.status.${row.status}`)}
              {row.error_code && ` · ${t(`delivery.code.${row.error_code}`)}`} ·{' '}
              {t('delivery.attempts', { count: row.attempts })}
            </span>
            <Button
              variant="secondary"
              disabled={retry.isPending}
              onClick={() => retry.mutate(row.id)}
            >
              {t('delivery.retry')}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Notifications() {
  const { t } = useTranslation('notifications');
  const state = useQuery({ queryKey, queryFn: () => api<State>('/notifications') });
  if (state.error) return <p role="alert">{errorText(t, state.error)}</p>;
  if (!state.data) return <p className="text-muted">{t('common:loading')}</p>;
  return (
    <>
      <p className="text-sm text-muted">{t('intro', { url: state.data.public_url })}</p>
      <Devices push={state.data.push} />
      <Form state={state.data} />
      <DeliveryOverview />
    </>
  );
}

export default defineSection({
  titleKey: 'notifications:title',
  order: 35,
  component: Notifications,
});
