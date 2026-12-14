import { formatDateTime } from '../i18n/format.ts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AuditLogEntry } from '@werkbank/shared';
import { defineSection } from '../app/section.ts';
import { Button } from '../components/Button.tsx';
import { api, errorText } from '../lib/api.ts';

function AuditLog() {
  const { t } = useTranslation('audit');
  const [open, setOpen] = useState(false);
  const log = useQuery({
    queryKey: ['audit-log'],
    queryFn: () => api<{ entries: AuditLogEntry[] }>('/audit-log'),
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
  if (log.error) return <p role="alert">{errorText(t, log.error)}</p>;
  if (!log.data) return null;
  if (log.data.entries.length === 0) return <p className="text-muted">{t('empty')}</p>;
  return (
    <ul className="flex max-h-80 flex-col gap-1 overflow-auto text-sm">
      {log.data.entries.map((entry) => (
        <li key={entry.id} className="flex flex-wrap gap-x-3">
          <time className="text-muted" dateTime={entry.created_at}>
            {formatDateTime(entry.created_at)}
          </time>
          <code>{entry.action}</code>
          <span className="break-all text-muted">{entry.actor}</span>
        </li>
      ))}
    </ul>
  );
}

export default defineSection({ titleKey: 'audit:title', order: 80, component: AuditLog });
