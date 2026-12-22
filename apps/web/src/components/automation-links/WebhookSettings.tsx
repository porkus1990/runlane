import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PublicConnection } from '@werkbank/shared';
import type { ProjectSummary } from '../../board/types.ts';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Field } from '../Field.tsx';
import { Select } from '../Select.tsx';

const endpointKey = ['automation', 'webhooks'];
const deliveryKey = ['automation', 'webhook-deliveries'];
const EVENT_TYPES = ['question.requested', 'run.failed', 'review.requested'] as const;
type WebhookEvent = (typeof EVENT_TYPES)[number];
interface Endpoint {
  id: string;
  project_id: string;
  direction: 'inbound' | 'outbound';
  url?: string;
  tenant?: string;
  path?: string;
}
interface Delivery {
  id: string;
  attempts: number;
  next_at: string;
  error: string | null;
  state: 'queued' | 'sending' | 'delivered' | 'failed' | 'cancelled' | 'unknown';
  status_code: number | null;
  event: { id: string; type: WebhookEvent; path: string; occurred_at: string };
}

function CreateEndpoint({
  projects,
  connections,
}: {
  projects: ProjectSummary[];
  connections: PublicConnection[];
}) {
  const { t } = useTranslation('automation-links');
  const client = useQueryClient();
  const [direction, setDirection] = useState<Endpoint['direction']>('inbound');
  const [project_id, setProject] = useState('');
  const [connection_id, setConnection] = useState('');
  const [path, setPath] = useState('');
  const [events, setEvents] = useState<WebhookEvent[]>([...EVENT_TYPES]);
  const ready = direction === 'inbound' || (!!connection_id && !!path && events.length > 0);
  const create = useMutation({
    mutationFn: () =>
      api<{ endpoint: Endpoint; secret: string }>('/automation/webhooks', {
        method: 'POST',
        body:
          direction === 'inbound'
            ? { direction, project_id }
            : { direction, project_id, connection_id, path, events },
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: endpointKey }),
  });
  return (
    <>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Select
            label={t('webhook.direction')}
            value={direction}
            onChange={(e) => {
              create.reset();
              setDirection(e.target.value as Endpoint['direction']);
            }}
          >
            <option value="inbound">{t('webhook.inbound')}</option>
            <option value="outbound">{t('webhook.outbound')}</option>
          </Select>
          <Select
            label={t('project')}
            value={project_id}
            onChange={(e) => setProject(e.target.value)}
            required
          >
            <option value="">{t('chooseProject')}</option>
            {projects.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </Select>
        </div>
        {direction === 'outbound' && (
          <>
            <Select
              label={t('webhook.n8nConnection')}
              value={connection_id}
              onChange={(e) => setConnection(e.target.value)}
              required
            >
              <option value="">{t('webhook.chooseN8n')}</option>
              {connections.map(({ id, name, config }) => (
                <option key={id} value={id}>
                  {name} · {String(config['tenant'])}.app.n8n.cloud
                </option>
              ))}
            </Select>
            {!connections.length && (
              <p className="text-sm text-muted">{t('webhook.verifyFirst')}</p>
            )}
            <Field
              label={t('webhook.path')}
              hint={t('webhook.pathHelp')}
              value={path}
              onChange={(e) => setPath(e.target.value)}
              required
            />
            <fieldset className="space-y-1">
              <legend className="text-sm font-medium">{t('webhook.events')}</legend>
              {EVENT_TYPES.map((event) => (
                <label key={event} className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="size-5"
                    checked={events.includes(event)}
                    onChange={(e) => {
                      setEvents(
                        e.target.checked
                          ? [...events, event]
                          : events.filter((value) => value !== event),
                      );
                    }}
                  />
                  {t(`webhook.eventLabels.${event}`)}
                </label>
              ))}
            </fieldset>
          </>
        )}
        <Button type="submit" disabled={!ready || !project_id || create.isPending}>
          {t('webhook.create')}
        </Button>
        {create.error && <p role="alert">{errorText(t, create.error)}</p>}
      </form>
      {create.data && (
        <div role="status" className="space-y-2 rounded-panel border border-border p-3">
          <p className="text-sm">{t('webhook.keepSecret')}</p>
          <code className="block break-all">{create.data.secret}</code>
          {create.data.endpoint.url && (
            <code className="block break-all">{create.data.endpoint.url}</code>
          )}
          <Button variant="secondary" onClick={() => create.reset()}>
            {t('webhook.hide')}
          </Button>
        </div>
      )}
    </>
  );
}

function History() {
  const { t, i18n } = useTranslation('automation-links');
  const [open, setOpen] = useState(false);
  const client = useQueryClient();
  const history = useQuery({
    queryKey: deliveryKey,
    enabled: open,
    refetchInterval: open ? 5_000 : false,
    queryFn: () => api<{ deliveries: Delivery[] }>('/automation/webhook-deliveries'),
  });
  const retry = useMutation({
    mutationFn: (id: string) =>
      api(`/automation/webhook-deliveries/${id}/retry`, { method: 'POST' }),
    onSuccess: () => client.invalidateQueries({ queryKey: deliveryKey }),
  });
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <details className="space-y-2" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">{t('webhook.history')}</summary>
      {history.error && <p role="alert">{errorText(t, history.error)}</p>}
      {retry.error && <p role="alert">{errorText(t, retry.error)}</p>}
      {history.data?.deliveries.length === 0 && (
        <p className="text-sm text-muted">{t('webhook.noDelivery')}</p>
      )}
      <ul className="divide-y divide-border">
        {history.data?.deliveries.map((entry) => (
          <li key={entry.id} className="space-y-1 py-2 text-sm">
            <p className="font-medium">
              {t(`webhook.eventLabels.${entry.event.type}`)} · {t(`webhook.states.${entry.state}`)}
            </p>
            <p>
              {date.format(new Date(entry.event.occurred_at))} ·{' '}
              {t('webhook.attempts', { count: entry.attempts })}
              {entry.status_code && ` · HTTP ${entry.status_code}`}
            </p>
            <code className="block break-all text-muted">{entry.event.id}</code>
            {entry.error && <p>{t(`webhook.deliveryErrors.${entry.error}`)}</p>}
            {entry.state === 'queued' && (
              <p>{t('webhook.next', { date: date.format(new Date(entry.next_at)) })}</p>
            )}
            {entry.state === 'failed' && (
              <Button
                variant="secondary"
                disabled={retry.isPending}
                onClick={() => retry.mutate(entry.id)}
              >
                {t('webhook.retry')}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function WebhookSettings({ projects }: { projects: ProjectSummary[] }) {
  const { t } = useTranslation('automation-links');
  const client = useQueryClient();
  const [confirm, setConfirm] = useState('');
  const endpoints = useQuery({
    queryKey: endpointKey,
    queryFn: () => api<{ endpoints: Endpoint[] }>('/automation/webhooks'),
  });
  const connections = useQuery({
    queryKey: ['connections'],
    queryFn: () => api<{ connections: PublicConnection[] }>('/connections'),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/automation/webhooks/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setConfirm('');
      void client.invalidateQueries({ queryKey: endpointKey });
    },
  });
  return (
    <section className="space-y-3 border-t border-border pt-3">
      <h3 className="font-semibold">{t('webhook.title')}</h3>
      <p className="text-sm text-muted">{t('webhook.help')}</p>
      {(endpoints.error || connections.error || remove.error) && (
        <p role="alert">{errorText(t, endpoints.error ?? connections.error ?? remove.error)}</p>
      )}
      <ul className="divide-y divide-border">
        {endpoints.data?.endpoints.map((endpoint) => (
          <li key={endpoint.id} className="space-y-2 py-2">
            <p className="text-sm font-medium">
              {t(`webhook.${endpoint.direction}`)} ·{' '}
              {projects.find(({ id }) => id === endpoint.project_id)?.name ??
                t('webhook.unavailableProject')}
            </p>
            <code className="block break-all text-sm">
              {endpoint.url ?? `https://${endpoint.tenant}.app.n8n.cloud${endpoint.path}`}
            </code>
            {confirm === endpoint.id ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="secondary"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(endpoint.id)}
                >
                  {t('webhook.confirmRemove')}
                </Button>
                <Button variant="ghost" onClick={() => setConfirm('')}>
                  {t('connections:form.cancel')}
                </Button>
              </div>
            ) : (
              <Button variant="secondary" onClick={() => setConfirm(endpoint.id)}>
                {t('webhook.remove')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      <CreateEndpoint
        projects={projects}
        connections={
          connections.data?.connections.filter(
            ({ type, status }) => type === 'n8n' && status === 'ok',
          ) ?? []
        }
      />
      <History />
    </section>
  );
}
