import { formatDateTime } from '../i18n/format.ts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AuditLogEntry } from '@runlane/shared';
import { defineSection } from '../app/section.ts';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { api, errorText } from '../lib/api.ts';
import { displayUser } from '../lib/deleted-user.ts';

interface Filter {
  actor: string;
  action: string;
  from: string;
  to: string;
}

const EMPTY: Filter = { actor: '', action: '', from: '', to: '' };

/** `datetime-local` has no zone; the browser's zone is meant, so convert to an ISO instant. */
const toIso = (local: string) => (local ? new Date(local).toISOString() : '');

function AuditLog() {
  const { t } = useTranslation('audit');
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Filter>(EMPTY);
  const [filter, setFilter] = useState<Filter>(EMPTY);
  const log = useInfiniteQuery({
    queryKey: ['audit-log', filter],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams({ limit: '50' });
      if (pageParam) query.set('cursor', pageParam);
      if (filter.actor) query.set('actor', filter.actor);
      if (filter.action) query.set('action', filter.action);
      if (filter.from) query.set('from', toIso(filter.from));
      if (filter.to) query.set('to', toIso(filter.to));
      return api<{ entries: AuditLogEntry[]; next_cursor: string | null }>(
        `/audit-log?${query.toString()}`,
      );
    },
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: open,
    staleTime: 0,
  });
  if (!open) {
    return (
      <Button variant="secondary" className="self-start" onClick={() => setOpen(true)}>
        {t('show')}
      </Button>
    );
  }
  const entries = log.data?.pages.flatMap((page) => page.entries) ?? [];
  const field = (key: keyof Filter, label: string, type = 'text') => (
    <Field
      label={label}
      type={type}
      value={draft[key]}
      maxLength={200}
      onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
    />
  );
  return (
    <div className="flex flex-col gap-3">
      <form
        className="grid gap-3 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          setFilter(draft);
        }}
      >
        {field('actor', t('actor'))}
        {field('action', t('action'))}
        {field('from', t('from'), 'datetime-local')}
        {field('to', t('to'), 'datetime-local')}
        <Button type="submit" variant="secondary" className="self-end">
          {t('apply')}
        </Button>
      </form>
      {log.error && <p role="alert">{errorText(t, log.error)}</p>}
      {log.data && entries.length === 0 && <p className="text-muted">{t('empty')}</p>}
      {entries.length > 0 && (
        <ul className="flex max-h-80 flex-col gap-1 overflow-auto text-sm">
          {entries.map((entry) => (
            <li key={entry.id} className="flex flex-wrap gap-x-3">
              <time className="text-muted" dateTime={entry.created_at}>
                {formatDateTime(entry.created_at)}
              </time>
              <code>{entry.action}</code>
              <span className="break-all text-muted">{displayUser(t, entry.actor)}</span>
            </li>
          ))}
        </ul>
      )}
      {log.hasNextPage && (
        <Button
          variant="secondary"
          className="self-start"
          disabled={log.isFetchingNextPage}
          onClick={() => void log.fetchNextPage()}
        >
          {t('more')}
        </Button>
      )}
    </div>
  );
}

export default defineSection({ titleKey: 'audit:title', order: 80, component: AuditLog });
