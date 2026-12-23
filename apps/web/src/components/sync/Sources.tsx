import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../../lib/api.ts';
import { formatDateTime } from '../../i18n/format.ts';
import {
  connectorsQuery,
  sourceBoardsQuery,
  sourcesQuery,
  type Connector,
  type Source,
} from '../../sync/api.ts';
import { Button } from '../Button.tsx';
import { useConfirm } from '../ConfirmDialog.tsx';
import { SourceBoards } from './SourceBoards.tsx';
import { SourceForm } from './SourceForm.tsx';

const WATCH_MS = 1000;
const WATCH_TIMES = 12;

function SourceItem({
  source,
  connector,
  connectors,
}: {
  source: Source;
  connector: Connector | undefined;
  connectors: Connector[];
}) {
  const { t } = useTranslation('sync');
  const client = useQueryClient();
  const { ask, dialog } = useConfirm();
  const [editing, setEditing] = useState(false);
  const [showBoards, setShowBoards] = useState(false);
  const [watching, setWatching] = useState(0);
  const boards = useQuery(sourceBoardsQuery(source.id));
  const list = boards.data?.boards ?? [];

  // After "discover" the run is asynchronous: look at the board list for a few seconds.
  useEffect(() => {
    if (watching <= 0) return;
    const timer = setTimeout(() => {
      void client.invalidateQueries({ queryKey: ['sync'] });
      setWatching((n) => n - 1);
    }, WATCH_MS);
    return () => clearTimeout(timer);
  }, [watching, client]);

  const refresh = () => client.invalidateQueries({ queryKey: sourcesQuery.queryKey });
  const discover = useMutation({
    mutationFn: () => api(`/sync/sources/${source.id}/discover`, { method: 'POST' }),
    onSuccess: () => {
      setShowBoards(true);
      setWatching(WATCH_TIMES);
    },
  });
  const toggle = useMutation({
    mutationFn: () =>
      api(`/sync/sources/${source.id}`, {
        method: 'PATCH',
        body: { status: source.status === 'paused' ? 'active' : 'paused' },
      }),
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: () => api(`/sync/sources/${source.id}`, { method: 'DELETE' }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['sync'] }),
  });
  const error = discover.error ?? toggle.error ?? remove.error;
  const boardsId = `source-boards-${source.id}`;

  return (
    <li
      aria-label={source.name}
      className="flex flex-col gap-3 rounded-control border border-border p-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="min-w-0 break-words font-semibold">{source.name}</h3>
        <span className="text-sm">{t(`status.${source.status}`)}</span>
      </div>
      <ul className="flex flex-col gap-0.5 text-sm text-muted">
        <li>{t('sources.connector', { name: connector?.title ?? source.connector })}</li>
        <li>
          {source.last_run_at
            ? t('sources.lastRun', { date: formatDateTime(source.last_run_at) })
            : t('sources.noRun')}
        </li>
        {source.next_run_at && (
          <li>{t('sources.nextRun', { date: formatDateTime(source.next_run_at) })}</li>
        )}
        {source.last_error_code && (
          <li className="text-danger">
            {t('sources.errorCode', { code: source.last_error_code })}
          </li>
        )}
        <li>
          {t('sources.counts', {
            detected: list.length,
            linked: list.filter((b) => b.state === 'linked').length,
          })}
        </li>
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={discover.isPending} onClick={() => discover.mutate()}>
          {t('sources.discover')}
        </Button>
        <Button
          variant="secondary"
          aria-expanded={showBoards}
          aria-controls={boardsId}
          onClick={() => setShowBoards(!showBoards)}
        >
          {showBoards ? t('sources.hideBoards') : t('sources.showBoards')}
        </Button>
        <Button variant="ghost" onClick={() => setEditing(true)}>
          {t('sources.edit')}
        </Button>
        <Button variant="ghost" disabled={toggle.isPending} onClick={() => toggle.mutate()}>
          {source.status === 'paused' ? t('sources.resume') : t('sources.pause')}
        </Button>
        <Button
          variant="ghost"
          onClick={async () => {
            if (
              await ask({
                message: t('sources.confirmDelete', { name: source.name }),
                confirmLabel: t('sources.confirmDeleteLabel'),
              })
            ) {
              remove.mutate();
            }
          }}
        >
          {t('sources.delete')}
        </Button>
      </div>
      {watching > 0 && (
        <p role="status" className="text-sm text-muted">
          {t('sources.discovering')}
        </p>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {errorText(t, error)}
        </p>
      )}
      <div id={boardsId} hidden={!showBoards}>
        {showBoards && <SourceBoards source={source} connector={connector} />}
      </div>
      {editing && (
        <SourceForm connectors={connectors} source={source} onClose={() => setEditing(false)} />
      )}
      {dialog}
    </li>
  );
}

/** Settings section for the owner: sync sources, their boards and how they are linked to projects. */
export function Sources() {
  const { t } = useTranslation('sync');
  const sources = useQuery(sourcesQuery);
  const connectors = useQuery(connectorsQuery);
  const [adding, setAdding] = useState(false);
  if (sources.error || connectors.error) {
    return (
      <p role="alert" className="text-danger">
        {errorText(t, sources.error ?? connectors.error)}
      </p>
    );
  }
  if (!sources.data || !connectors.data) return null;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-muted">{t('sources.intro')}</p>
      {connectors.data.length === 0 && (
        <p className="text-sm text-muted">{t('sources.noConnectors')}</p>
      )}
      {sources.data.length === 0 ? (
        <p className="text-sm text-muted">{t('sources.empty')}</p>
      ) : (
        <ul aria-label={t('sources.listLabel')} className="flex flex-col gap-3">
          {sources.data.map((source) => (
            <SourceItem
              key={source.id}
              source={source}
              connector={connectors.data.find((c) => c.name === source.connector)}
              connectors={connectors.data}
            />
          ))}
        </ul>
      )}
      <div>
        <Button disabled={connectors.data.length === 0} onClick={() => setAdding(true)}>
          {t('sources.add')}
        </Button>
      </div>
      {adding && <SourceForm connectors={connectors.data} onClose={() => setAdding(false)} />}
    </div>
  );
}
