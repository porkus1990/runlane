import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { activeLanguage } from '../../i18n/index.ts';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from '@tanstack/react-router';
import {
  SYNC_CONFLICT_RULES,
  SYNC_DIRECTIONS,
  type SyncConflictRule,
  type SyncDirection,
} from '@runlane/shared';
import { projectsQuery } from '../../board/api.ts';
import { api, errorText } from '../../lib/api.ts';
import {
  sourceBoardsQuery,
  type Connector,
  type LinkRequest,
  type LinkResult,
  type Source,
  type SourceBoard,
} from '../../sync/api.ts';
import { suggestedDirection } from '../../sync/view.ts';
import { Button } from '../Button.tsx';
import { Field } from '../Field.tsx';
import { Select } from '../Select.tsx';

interface Row {
  mode: 'new' | 'existing';
  name: string;
  project: string;
  profile: string;
  /** `null` until the person chooses: then the suggestion for source and profile applies. */
  direction: SyncDirection | null;
  conflict: SyncConflictRule;
}

const rowFor = (board: SourceBoard): Row => ({
  mode: 'new',
  name: board.name,
  project: '',
  profile: '',
  direction: null,
  conflict: 'runlane_leads',
});

/** Discovered boards of one source: multi-select, per board target, profile, direction and conflict rule. */
export function SourceBoards({
  source,
  connector,
}: {
  source: Source;
  connector: Connector | undefined;
}) {
  const { t } = useTranslation('sync');
  const client = useQueryClient();
  const boards = useQuery(sourceBoardsQuery(source.id));
  const projects = useQuery(projectsQuery);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const [result, setResult] = useState<string[]>([]);
  const profiles = connector?.profiles ?? [];

  const list = boards.data?.boards ?? [];
  const selectable = list.filter((b) => b.state !== 'linked');
  const rowOf = (board: SourceBoard): Row => rows[board.id] ?? rowFor(board);
  const patch = (board: SourceBoard, change: Partial<Row>) =>
    setRows((current) => ({ ...current, [board.id]: { ...rowOf(board), ...change } }));
  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const chosen = selectable.filter((b) => selected.has(b.id));

  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ['sync'] }),
      client.invalidateQueries({ queryKey: projectsQuery.queryKey }),
    ]);

  const connect = useMutation({
    mutationFn: (entries: LinkRequest[]) =>
      api<{ links: LinkResult[] }>(`/sync/sources/${source.id}/boards/link`, {
        method: 'POST',
        body: { boards: entries, locale: activeLanguage() },
      }),
    onSuccess: async (data) => {
      const byId = new Map(list.map((b) => [b.id, b]));
      setResult(
        data.links.map((entry) =>
          t(entry.project.created ? 'boards.resultCreated' : 'boards.resultExisting', {
            board: byId.get(entry.link.board.id)?.name ?? entry.link.board.name,
            project: entry.project.slug,
          }),
        ),
      );
      setSelected(new Set());
      await refresh();
    },
  });
  const ignore = useMutation({
    mutationFn: async (ids: string[]) => {
      for (const id of ids) {
        await api(`/sync/sources/${source.id}/boards/${id}/ignore`, { method: 'POST' });
      }
      return ids.length;
    },
    onSuccess: async (count) => {
      setResult([t('boards.ignored', { count })]);
      setSelected(new Set());
      await refresh();
    },
  });

  const submit = () => {
    setProblem(null);
    setResult([]);
    const entries: LinkRequest[] = [];
    for (const board of chosen) {
      const row = rowOf(board);
      if (row.mode === 'existing' && !row.project)
        return setProblem(t('boards.needProject', { name: board.name }));
      if (row.mode === 'new' && !row.name.trim())
        return setProblem(t('boards.needName', { name: board.name }));
      entries.push({
        board_id: board.id,
        ...(row.mode === 'existing'
          ? { project_id: row.project }
          : { create: { name: row.name.trim() } }),
        ...(row.profile ? { profile: row.profile } : {}),
        ...(row.direction ? { direction: row.direction } : {}),
        conflict_rule: row.conflict,
      });
    }
    if (entries.length > 0) connect.mutate(entries);
  };

  if (boards.error) {
    return (
      <p role="alert" className="text-danger">
        {errorText(t, boards.error)}
      </p>
    );
  }
  if (!boards.data) return null;
  const busy = connect.isPending || ignore.isPending;
  const error = connect.error ?? ignore.error;

  return (
    <div className="flex flex-col gap-3">
      <h4 className="font-medium">{t('boards.title', { name: source.name })}</h4>
      {list.length === 0 && <p className="text-sm text-muted">{t('boards.empty')}</p>}
      {boards.data.next_cursor && <p className="text-sm text-muted">{t('boards.moreBoards')}</p>}
      {selectable.length > 1 && (
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input
            type="checkbox"
            className="size-5"
            checked={chosen.length === selectable.length}
            onChange={(e) =>
              setSelected(new Set(e.target.checked ? selectable.map((b) => b.id) : []))
            }
          />
          {t('boards.selectAll')}
        </label>
      )}
      {list.length > 0 && (
        <ul aria-label={t('boards.listLabel')} className="flex flex-col gap-2">
          {list.map((board) => {
            const row = rowOf(board);
            const on = selected.has(board.id);
            const linked = board.state === 'linked';
            const names = board.links.map(
              (l) => projects.data?.find((p) => p.id === l.project_id)?.slug ?? l.project_id,
            );
            return (
              <li
                key={board.id}
                className="flex flex-col gap-2 rounded-control border border-border p-3"
              >
                <div className="flex flex-wrap items-center gap-3">
                  {!linked && (
                    <input
                      type="checkbox"
                      className="size-5"
                      aria-label={t('boards.select', { name: board.name })}
                      checked={on}
                      onChange={() => toggle(board.id)}
                    />
                  )}
                  <span className="min-w-0 break-words font-medium">{board.name}</span>
                  <span className="text-sm text-muted">{t(`boardState.${board.state}`)}</span>
                  {linked && names.length > 0 && (
                    <span className="text-sm text-muted">
                      {t('boards.linkedTo', { project: names.join(', ') })}
                    </span>
                  )}
                  {board.state === 'proposed' && (
                    <Button
                      variant="ghost"
                      className="ml-auto"
                      disabled={busy}
                      aria-label={`${t('boards.ignore')}: ${board.name}`}
                      onClick={() => ignore.mutate([board.id])}
                    >
                      {t('boards.ignore')}
                    </Button>
                  )}
                </div>
                {on && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Select
                      label={`${t('boards.mode')}: ${board.name}`}
                      value={row.mode}
                      onChange={(e) => patch(board, { mode: e.target.value as Row['mode'] })}
                    >
                      <option value="new">{t('boards.modeNew')}</option>
                      <option value="existing">{t('boards.modeExisting')}</option>
                    </Select>
                    {row.mode === 'new' ? (
                      <Field
                        label={`${t('boards.projectName')}: ${board.name}`}
                        value={row.name}
                        maxLength={100}
                        onChange={(e) => patch(board, { name: e.target.value })}
                      />
                    ) : (
                      <Select
                        label={`${t('boards.project')}: ${board.name}`}
                        value={row.project}
                        onChange={(e) => patch(board, { project: e.target.value })}
                      >
                        <option value="">{t('boards.chooseProject')}</option>
                        {projects.data?.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </Select>
                    )}
                    {profiles.length > 0 && (
                      <Select
                        label={`${t('boards.profile')}: ${board.name}`}
                        value={row.profile}
                        onChange={(e) => patch(board, { profile: e.target.value })}
                      >
                        <option value="">{t('boards.noProfile')}</option>
                        {profiles.map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </Select>
                    )}
                    <Select
                      label={`${t('boards.direction')}: ${board.name}`}
                      value={
                        row.direction ?? suggestedDirection(connector?.capabilities, row.profile)
                      }
                      onChange={(e) => patch(board, { direction: e.target.value as SyncDirection })}
                    >
                      {SYNC_DIRECTIONS.map((d) => (
                        <option key={d} value={d}>
                          {t(`direction.${d}`)}
                        </option>
                      ))}
                    </Select>
                    <Select
                      label={`${t('boards.conflictRule')}: ${board.name}`}
                      aria-describedby={`sync-rule-${board.id}`}
                      value={row.conflict}
                      onChange={(e) =>
                        patch(board, { conflict: e.target.value as SyncConflictRule })
                      }
                    >
                      {SYNC_CONFLICT_RULES.map((c) => (
                        <option key={c} value={c}>
                          {t(`conflictRule.${c}`)}
                        </option>
                      ))}
                    </Select>
                    <p id={`sync-rule-${board.id}`} className="text-sm text-muted sm:col-span-2">
                      {t(`conflictRuleHint.${row.conflict}`)}
                    </p>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {selectable.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={busy || chosen.length === 0} onClick={submit}>
            {t('boards.connect')}
          </Button>
          <Button
            variant="secondary"
            disabled={busy || chosen.length === 0}
            onClick={() => {
              setResult([]);
              ignore.mutate(chosen.filter((b) => b.state !== 'ignored').map((b) => b.id));
            }}
          >
            {t('boards.ignoreSelected')}
          </Button>
          <span role="status" className="text-sm text-muted">
            {t('boards.selected', { count: chosen.length })}
          </span>
        </div>
      )}
      {(problem || error) && (
        <p role="alert" className="text-danger">
          {problem ?? errorText(t, error)}
        </p>
      )}
      {result.length > 0 && (
        <div role="status" className="flex flex-col gap-1 text-sm">
          <p className="font-medium">{t('boards.resultTitle')}</p>
          <ul className="list-disc pl-5">
            {result.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p className="text-muted">{t('boards.firstRunHint')}</p>
          <Link to="/" className="underline">
            {t('boards.openProjects')}
          </Link>
        </div>
      )}
    </div>
  );
}
