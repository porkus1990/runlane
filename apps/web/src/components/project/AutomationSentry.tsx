import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Field } from '../Field.tsx';
import { Select } from '../Select.tsx';

type Props = { projectId: string; policyVersion: number; enabled: boolean };
interface WatchList {
  connections: { id: string; name: string }[];
  watches: { id: string; group_id: string; release: string; state: string; last_seen: string }[];
}

export function AutomationSentry({ projectId, policyVersion, enabled }: Props) {
  const { t, i18n } = useTranslation('automationSentry');
  const qc = useQueryClient();
  const url = '/projects/' + projectId + '/automation/sentry';
  const queryKey = ['sentry-watches', projectId, policyVersion];
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => api<WatchList>(url, { signal }),
    refetchInterval: 60_000,
  });
  const [reset, setReset] = useState(0);
  const mutate = useMutation({
    mutationFn: (input: FormData | string) => {
      if (typeof input === 'string') return api(url + '/' + input, { method: 'DELETE' });
      const check = String(input.get('check_name')).trim();
      return api(url, {
        method: 'POST',
        body: {
          connection_id: input.get('connection_id'),
          group_id: input.get('group_id'),
          release: input.get('release'),
          deployed_at: new Date(String(input.get('deployed_at'))).toISOString(),
          policy_version: policyVersion,
          ...(check && { check_name: check }),
        },
      });
    },
    onSuccess: async (_, input) => {
      if (typeof input !== 'string') setReset((x) => x + 1);
      await qc.invalidateQueries({ queryKey: ['sentry-watches', projectId] });
    },
  });
  const list = query.data;
  if (!enabled && !list?.watches.length && !query.error) return null;
  const error = query.error ?? mutate.error;
  return (
    <section className="flex min-w-0 flex-col gap-3 border-t border-border pt-3">
      <h4 className="font-medium">{t('title')}</h4>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {errorText(t, error)}
        </p>
      )}
      {list?.watches.map((w) => (
        <div key={w.id} className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 text-sm">
            <p className="break-all font-medium">
              #{w.group_id} · {w.release}
            </p>
            <p className="text-muted">
              {t('state.' + w.state)} ·{' '}
              {t('seen', { date: new Date(w.last_seen).toLocaleString(i18n.language) })}
            </p>
          </div>
          <Button
            variant="secondary"
            disabled={mutate.isPending}
            onClick={() => mutate.mutate(w.id)}
          >
            {t('revoke')}
          </Button>
        </div>
      ))}
      {enabled &&
        list &&
        (list.connections.length === 0 ? (
          <p className="text-sm text-muted">{t('noConnection')}</p>
        ) : (
          <form
            className="flex flex-col gap-3"
            key={policyVersion + '-' + reset}
            onSubmit={(e) => {
              e.preventDefault();
              if (!mutate.isPending) mutate.mutate(new FormData(e.currentTarget));
            }}
          >
            <p className="text-sm text-muted">{t('hint')}</p>
            <fieldset disabled={mutate.isPending} className="grid min-w-0 gap-3 sm:grid-cols-2">
              <Select label={t('connection')} name="connection_id" required>
                {list.connections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
              <Field
                label={t('group')}
                name="group_id"
                inputMode="numeric"
                pattern="[1-9][0-9]{0,19}"
                required
              />
              <Field label={t('release')} name="release" required maxLength={200} />
              <Field label={t('deployed')} name="deployed_at" type="datetime-local" required />
            </fieldset>
            <Field
              label={t('check')}
              hint={t('checkHint')}
              name="check_name"
              disabled={mutate.isPending}
              maxLength={100}
            />
            <Button type="submit" className="self-start" disabled={mutate.isPending}>
              {t('enable')}
            </Button>
          </form>
        ))}
    </section>
  );
}
