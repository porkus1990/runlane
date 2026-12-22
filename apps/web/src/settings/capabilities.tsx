import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { CONNECTOR_CATALOG, type PublicConnection } from '@werkbank/shared';
import { defineSection } from '../app/section.ts';
import { connectionsKey } from '../components/connections/ConnectionAccount.tsx';
import { formatDateTime } from '../i18n/format.ts';
import { api, errorText } from '../lib/api.ts';

function Catalog() {
  const { t } = useTranslation('capabilities');
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState(false);
  const accounts = useQuery({
    queryKey: connectionsKey,
    queryFn: () => api<{ connections: PublicConnection[] }>('/connections'),
    enabled: expanded,
  });
  const found = CONNECTOR_CATALOG.filter((c) =>
    [c.name, c.build, c.proof, c.endpoint]
      .join(' ')
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  return (
    <details onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary className="cursor-pointer py-2 font-medium">{t('show')}</summary>
      {expanded && (
        <div className="mt-2 grid min-w-0 gap-3">
          <p className="text-sm text-muted">{t('notice')}</p>
          <input
            aria-label={t('search')}
            placeholder={t('search')}
            type="search"
            className="min-h-11 min-w-0 rounded-control border border-border bg-surface px-3"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {accounts.error && <p role="alert">{errorText(t, accounts.error)}</p>}
          <p role="status">{t('results', { total: found.length })}</p>
          <ul className="grid gap-2">
            {found.map((c) => {
              const matches =
                accounts.data?.connections.filter(
                  (a) =>
                    (a.type === c.connection &&
                      (a.type !== 'microsoft_graph' ||
                        c.build === 'K18' ||
                        a.config['service'] ===
                          (
                            {
                              K19: 'mail',
                              K20: 'calendar',
                              K21: 'drive',
                              K22: 'sharepoint',
                            } as Record<string, string>
                          )[c.build])) ||
                    (['K12', 'K13'].includes(c.build) && a.type === 'googledrive'),
                ) ?? [];
              return (
                <li key={c.name} className="grid min-w-0 gap-1 border-t border-border py-3 text-sm">
                  <h3 className="font-medium">
                    {c.name}{' '}
                    <span className="text-muted">
                      {c.build} · {c.proof}
                    </span>
                  </h3>
                  <p>{c.access.map((mode) => t('access.' + mode)).join(' · ')}</p>
                  {c.connection && (
                    <p className="text-muted">
                      {t('adapter')} {c.connection} {c.endpoint}
                    </p>
                  )}
                  {matches.map((a) => (
                    <p className="break-words" key={a.id}>
                      {a.name} · {t('check.' + a.status)}{' '}
                      {a.last_checked_at && formatDateTime(a.last_checked_at)}{' '}
                      {a.scopes.length > 0 && ' · ' + a.scopes.join(', ')}
                    </p>
                  ))}
                  <details>
                    <summary className="cursor-pointer py-2">{t('unverified')}</summary>
                    <p className="wrap-anywhere">
                      {t('test')} {c.localTest ?? t('pending')}
                    </p>
                    <p>{t('open')}</p>
                  </details>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </details>
  );
}
export default defineSection({
  titleKey: 'capabilities:title',
  order: 24,
  ownerOnly: true,
  component: Catalog,
});
