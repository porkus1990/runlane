/** The own notifications of an account: which cards and events, and the own devices. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../../lib/api.ts';
import {
  currentSubscription,
  deviceId,
  deviceLabel,
  pushSupported,
  subscribe,
} from '../../lib/push.ts';
import { Button } from '../Button.tsx';
import { Check } from '../Check.tsx';

const queryKey = ['my-notifications'];
const SCOPES = ['mine', 'all', 'off'] as const;
const EVENTS = ['waiting', 'done', 'failed'] as const;

interface Mine {
  scope: (typeof SCOPES)[number];
  events: Record<(typeof EVENTS)[number], boolean> & {
    daily?: boolean;
    quiet?: { from: number; until: number } | undefined;
  };
  push: { devices: { id: string; label: string; created_at: string }[] };
}

function Devices({ push }: { push: Mine['push'] }) {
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
          (await api<{ public_key: string }>('/me/notifications/push/key', { method: 'POST' }))
            .public_key,
      );
      setDenied(!subscription);
      if (!subscription) return;
      const { endpoint, keys } = subscription.toJSON();
      await api('/me/notifications/push', {
        method: 'POST',
        body: { subscription: { endpoint, keys }, label: deviceLabel(navigator.userAgent) },
      });
    },
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      await api(`/me/notifications/push/${id}`, { method: 'DELETE' });
      if (id === mine.data) await (await currentSubscription())?.unsubscribe();
    },
    onSettled: refresh,
  });
  const active = push.devices.some((d) => d.id === mine.data);
  const error = add.error ?? remove.error;

  return (
    <div className="flex flex-col gap-2">
      <h4 className="font-medium">{t('push.title')}</h4>
      <p className="text-sm text-muted">{t(supported ? 'push.hint' : 'push.unsupported')}</p>
      {supported && !active && (
        <Button className="self-start" disabled={add.isPending} onClick={() => add.mutate()}>
          {t('push.add')}
        </Button>
      )}
      {denied && <p role="alert">{t('push.denied')}</p>}
      {error && <p role="alert">{errorText(t, error)}</p>}
      {push.devices.length === 0 && <p className="text-sm text-muted">{t('push.none')}</p>}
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

function Choice({ saved }: { saved: Mine }) {
  const { t } = useTranslation('notifications');
  const client = useQueryClient();
  const [scope, setScope] = useState(saved.scope);
  const [events, setEvents] = useState(saved.events);
  const save = useMutation({
    mutationFn: () => api<Mine>('/me/notifications', { method: 'PUT', body: { scope, events } }),
    onSuccess: (next) => client.setQueryData(queryKey, next),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };
  return (
    <form onSubmit={submit} onChange={() => save.reset()} className="flex flex-col gap-3">
      <fieldset>
        <legend className="font-medium">{t('mine.scope')}</legend>
        {SCOPES.map((value) => (
          <Check
            key={value}
            radio="notification-scope"
            label={t(`mine.scopes.${value}`)}
            checked={scope === value}
            onChange={() => setScope(value)}
          />
        ))}
        <p className="text-sm text-muted">{t('mine.scopeHint')}</p>
      </fieldset>
      <fieldset disabled={scope === 'off'} className="disabled:opacity-60">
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
      <fieldset disabled={scope === 'off'} className="flex flex-col gap-2 disabled:opacity-60">
        <legend className="font-medium">{t('mine.orderHeading')}</legend>
        <Check
          label={t('mine.daily')}
          disabled={!events.done}
          checked={!!events.daily}
          onChange={(daily) => setEvents({ ...events, daily })}
        />
        <p className="text-sm text-muted">{t('mine.dailyHint')}</p>
        <Check
          label={t('mine.quiet')}
          checked={!!events.quiet}
          onChange={(enabled) =>
            setEvents({ ...events, quiet: enabled ? { from: 22, until: 7 } : undefined })
          }
        />
        {events.quiet && (
          <div className="flex flex-wrap gap-3">
            {(['from', 'until'] as const).map((field) => (
              <label key={field} className="flex flex-col gap-1">
                {t('mine.' + field)}
                <select
                  className="min-h-11 rounded-control border border-border bg-bg px-2"
                  value={events.quiet![field]}
                  onChange={(e) =>
                    setEvents({
                      ...events,
                      quiet: { ...events.quiet!, [field]: Number(e.target.value) },
                    })
                  }
                >
                  {Array.from({ length: 24 }, (_, n) => (
                    <option
                      key={n}
                      value={n}
                      disabled={events.quiet![field === 'from' ? 'until' : 'from'] === n}
                    >
                      {String(n).padStart(2, '0')}:00 UTC
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        )}
      </fieldset>
      {save.error && <p role="alert">{errorText(t, save.error)}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={save.isPending}>
          {t('mine.save')}
        </Button>
        {save.isSuccess && <span role="status">{t('saved')}</span>}
      </div>
    </form>
  );
}

export function MyNotifications() {
  const { t } = useTranslation('notifications');
  const mine = useQuery({ queryKey, queryFn: () => api<Mine>('/me/notifications') });
  return (
    // Not a `section`: the settings panel around it is the only one of the account.
    <div role="region" aria-labelledby="my-notifications" className="flex flex-col gap-3">
      <h3 id="my-notifications" className="font-medium">
        {t('title')}
      </h3>
      {mine.error && <p role="alert">{errorText(t, mine.error)}</p>}
      {!mine.data && !mine.error && <p className="text-muted">{t('common:loading')}</p>}
      {mine.data && (
        <>
          <Choice saved={mine.data} />
          <Devices push={mine.data.push} />
        </>
      )}
    </div>
  );
}
