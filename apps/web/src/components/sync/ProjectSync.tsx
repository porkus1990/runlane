import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  SYNC_CONFLICT_RULES,
  SYNC_DIRECTIONS,
  type Column,
  type Project,
  type SyncConflictRule,
  type SyncDirection,
  type SyncMapping,
} from '@runlane/shared';
import { boardQuery } from '../../board/api.ts';
import { formatDateTime } from '../../i18n/format.ts';
import { api, errorText } from '../../lib/api.ts';
import { useProjectPermissions } from '../../lib/permissions.ts';
import { linkPath, projectLinksQuery, type Preview, type ProjectLink } from '../../sync/api.ts';
import { useSyncLive } from '../../sync/live.ts';
import { normalizeMapping } from '../../sync/mapping.ts';
import { useSyncCounts } from '../../sync/useSyncCounts.ts';
import { errorKey, usesHints } from '../../sync/view.ts';
import { Button } from '../Button.tsx';
import { useConfirm } from '../Confirmation.tsx';
import { Dialog } from '../Dialog.tsx';
import { Select } from '../Select.tsx';
import { MappingEditor } from './MappingEditor.tsx';
import { ConflictList } from './ConflictList.tsx';
import { PreviewTable } from './PreviewTable.tsx';
import { EnableReport } from './EnableReport.tsx';
import { RunList } from './RunList.tsx';
import { SyncBadges } from './SyncBadges.tsx';

function LinkItem({
  project,
  link,
  columns,
  canManage,
}: {
  project: Project;
  link: ProjectLink;
  columns: Column[];
  canManage: boolean;
}) {
  const { t } = useTranslation('sync');
  const client = useQueryClient();
  const ask = useConfirm();
  const [direction, setDirection] = useState<SyncDirection>(link.direction);
  const [rule, setRule] = useState<SyncConflictRule>(link.conflict_rule);
  const [showMapping, setShowMapping] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewed, setPreviewed] = useState(link.last_run_at !== null);
  const [started, setStarted] = useState(false);
  const [saved, setSaved] = useState(false);
  const base = linkPath(project.id, link.id);
  const refresh = () => client.invalidateQueries({ queryKey: ['sync', 'links'] });

  const update = useMutation({
    mutationFn: (body: Record<string, unknown>) => api(base, { method: 'PATCH', body }),
    onSuccess: async () => {
      setSaved(true);
      await refresh();
    },
  });
  const dryRun = useMutation({
    mutationFn: () => api<Preview>(`${base}/preview`, { method: 'POST' }),
    onSuccess: (data) => {
      setPreview(data);
      setPreviewed(true);
    },
  });
  const run = useMutation({
    mutationFn: () => api(`${base}/run`, { method: 'POST' }),
    onSuccess: () => {
      setStarted(true);
    },
  });
  const remove = useMutation({
    mutationFn: () => api(base, { method: 'DELETE' }),
    onSuccess: refresh,
  });
  const error = update.error ?? dryRun.error ?? run.error ?? remove.error;
  const settingsChanged = direction !== link.direction || rule !== link.conflict_rule;
  const mapping = normalizeMapping(link.mapping);
  const mappingId = `sync-mapping-${link.id}`;

  return (
    <li
      aria-label={link.board.name}
      className="flex flex-col gap-3 rounded-control border border-border p-3"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h4 className="min-w-0 break-words font-semibold">{link.board.name}</h4>
        <span
          className={`rounded-full border px-2 text-xs font-medium ${
            link.status === 'error'
              ? 'border-danger text-danger'
              : link.status === 'paused'
                ? 'border-border text-muted'
                : 'border-success text-success'
          }`}
        >
          {t('project.stateLabel', { state: t(`status.${link.status}`) })}
        </span>
        {link.open_conflicts > 0 &&
          (usesHints(link) ? (
            <span className="rounded-full border border-border px-2 text-xs font-medium text-muted">
              {t('project.openHints', { count: link.open_conflicts })}
            </span>
          ) : (
            <span className="rounded-full border border-warning px-2 text-xs font-medium text-warning">
              {t('project.openConflicts', { count: link.open_conflicts })}
            </span>
          ))}
      </div>
      <ul className="flex flex-col gap-0.5 text-sm text-muted">
        <li>{t('project.source', { source: link.source.name })}</li>
        <li>
          {t('project.direction')}: {t(`direction.${link.direction}`)}
        </li>
        <li>
          {t('project.conflictRule')}: {t(`conflictRule.${link.conflict_rule}`)}
        </li>
        <li>
          {link.last_run_at
            ? t('project.lastRun', { date: formatDateTime(link.last_run_at) })
            : t('project.noRun')}
        </li>
        {link.next_run_at && (
          <li>{t('project.nextRun', { date: formatDateTime(link.next_run_at) })}</li>
        )}
        {link.last_error_code && (
          <li className="text-danger">
            {t('project.errorText', { text: t(`runs.error.${errorKey(link.last_error_code)}`) })}
          </li>
        )}
      </ul>
      {canManage && (
        <EnableReport
          project={project.id}
          link={link}
          onEnabled={() => {
            setDirection('two_way');
            setSaved(true);
          }}
        />
      )}
      <RunList project={project.id} link={link.id} hints={usesHints(link)} />

      {canManage && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Select
            label={`${t('project.direction')}: ${link.board.name}`}
            value={direction}
            onChange={(e) => {
              setDirection(e.target.value as SyncDirection);
              setSaved(false);
            }}
          >
            {SYNC_DIRECTIONS.map((d) => (
              <option key={d} value={d}>
                {t(`direction.${d}`)}
              </option>
            ))}
          </Select>
          <Select
            label={`${t('project.conflictRule')}: ${link.board.name}`}
            aria-describedby={`${mappingId}-rule`}
            value={rule}
            onChange={(e) => {
              setRule(e.target.value as SyncConflictRule);
              setSaved(false);
            }}
          >
            {SYNC_CONFLICT_RULES.map((c) => (
              <option key={c} value={c}>
                {t(`conflictRule.${c}`)}
              </option>
            ))}
          </Select>
          <p id={`${mappingId}-rule`} className="text-sm text-muted sm:col-span-2">
            {t(`conflictRuleHint.${rule}`)}
          </p>
          <div>
            <Button
              variant="secondary"
              disabled={!settingsChanged || update.isPending}
              onClick={() => update.mutate({ direction, conflict_rule: rule })}
            >
              {t('project.saveSettings')}
            </Button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          aria-expanded={showMapping}
          aria-controls={mappingId}
          onClick={() => setShowMapping(!showMapping)}
        >
          {showMapping
            ? t('project.mappingHide')
            : canManage
              ? t('project.mappingToggle')
              : t('project.mappingShow')}
        </Button>
        {canManage && (
          <>
            <Button variant="secondary" disabled={dryRun.isPending} onClick={() => dryRun.mutate()}>
              {dryRun.isPending ? t('project.previewing') : t('project.preview')}
            </Button>
            <Button
              disabled={run.isPending || link.status === 'paused' || !previewed}
              aria-describedby={previewed ? undefined : `${mappingId}-needs-preview`}
              onClick={() => run.mutate()}
            >
              {t('project.run')}
            </Button>
            <Button
              variant="ghost"
              disabled={update.isPending}
              onClick={() =>
                update.mutate({ status: link.status === 'paused' ? 'active' : 'paused' })
              }
            >
              {link.status === 'paused' ? t('project.resume') : t('project.pause')}
            </Button>
            <Button
              variant="ghost"
              onClick={async () => {
                if (
                  await ask({
                    message: t('project.confirmDelete', { board: link.board.name }),
                    confirmLabel: t('project.confirmDeleteLabel'),
                  })
                ) {
                  remove.mutate();
                }
              }}
            >
              {t('project.delete')}
            </Button>
          </>
        )}
      </div>
      {canManage && !previewed && (
        <p id={`${mappingId}-needs-preview`} className="text-sm text-muted">
          {t('project.runNeedsPreview')}
        </p>
      )}
      {started && (
        <p role="status" className="text-sm">
          {t('project.runStarted')}
        </p>
      )}
      {saved && (
        <p role="status" className="text-sm text-success">
          {t('project.saved')}
        </p>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {errorText(t, error)}
        </p>
      )}
      {preview && <PreviewTable preview={preview} hints={usesHints(link)} />}
      <div id={mappingId} hidden={!showMapping}>
        {showMapping && (
          <MappingEditor
            key={JSON.stringify(mapping)}
            mapping={mapping}
            columns={columns}
            readOnly={!canManage}
            saving={update.isPending}
            onSave={(next: SyncMapping) => {
              setPreviewed(false);
              setPreview(null);
              update.mutate({ mapping: next });
            }}
          />
        )}
      </div>
    </li>
  );
}

function SyncDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const { t } = useTranslation('sync');
  const rights = useProjectPermissions(project.slug);
  const board = useQuery(boardQuery(project.slug));
  const links = useQuery(projectLinksQuery(project.id));
  const canManage = rights.manage || rights.admin;
  const counts = useSyncCounts(project.id, links.data, canManage);
  useSyncLive(project.id);
  return (
    <Dialog title={t('project.title')} onClose={onClose}>
      <p className="text-sm text-muted">{t('project.intro')}</p>
      {rights.ready && !canManage && <p className="text-sm text-muted">{t('project.readOnly')}</p>}
      {links.error && (
        <p role="alert" className="text-danger">
          {errorText(t, links.error)}
        </p>
      )}
      {links.data && links.data.length === 0 && (
        <p className="text-sm text-muted">{t('project.empty')}</p>
      )}
      {links.data && links.data.length > 0 && (
        <ul aria-label={t('project.listLabel')} className="flex flex-col gap-3">
          {links.data.map((link) => (
            <LinkItem
              key={link.id}
              project={project}
              link={link}
              columns={board.data?.columns ?? []}
              canManage={canManage}
            />
          ))}
        </ul>
      )}
      {canManage && links.data && links.data.length > 0 && (
        <ConflictList
          project={project}
          cards={board.data?.cards ?? []}
          links={links.data}
          overview={counts.cards}
        />
      )}
    </Dialog>
  );
}

/**
 * Button and dialog "Synchronisierung" in the project: leads and the owner manage the links, everybody else sees
 * the status (read only), and only if the project has links at all.
 */
export function ProjectSync({ project }: { project: Project }) {
  const { t } = useTranslation('sync');
  const rights = useProjectPermissions(project.slug);
  const links = useQuery({ ...projectLinksQuery(project.id), enabled: rights.ready });
  const [open, setOpen] = useState(false);
  const canManage = rights.manage || rights.admin;
  const counts = useSyncCounts(project.id, links.data, rights.ready && canManage);
  useSyncLive(project.id);
  if (!rights.ready) return null;
  if (!canManage && !(links.data && links.data.length > 0)) return null;
  return (
    <>
      <Button variant="ghost" className="shrink-0" onClick={() => setOpen(true)}>
        {t('project.button')}
        <span className="ml-2 inline-flex flex-wrap items-center gap-1 empty:hidden">
          <SyncBadges {...counts} />
        </span>
      </Button>
      {open && <SyncDialog project={project} onClose={() => setOpen(false)} />}
    </>
  );
}

/**
 * The counts next to the project name where the button above is folded into the menu (phones and narrow
 * windows); tapping them opens the same dialog.
 */
export function SyncCount({ project }: { project: Project }) {
  const { t } = useTranslation('sync');
  const rights = useProjectPermissions(project.slug);
  const links = useQuery({ ...projectLinksQuery(project.id), enabled: rights.ready });
  const canManage = rights.ready && (rights.manage || rights.admin);
  const counts = useSyncCounts(project.id, links.data, canManage);
  const [open, setOpen] = useState(false);
  useSyncLive(project.id);
  const any = counts.hints + counts.conflicts + counts.unsent > 0;
  return (
    <>
      {any && (
        <button
          type="button"
          className="flex min-h-11 shrink-0 flex-wrap items-center gap-1 xl:hidden"
          onClick={() => setOpen(true)}
        >
          <span className="sr-only">{t('project.button')}: </span>
          <SyncBadges {...counts} />
        </button>
      )}
      {open && <SyncDialog project={project} onClose={() => setOpen(false)} />}
    </>
  );
}
