/** Step 1: choose repositories from GitHub, from a list or from folders on a runner. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PublicConnection } from '@werkbank/shared';
import { api, errorText } from '../../lib/api.ts';
import { Glyph } from '../Glyph.tsx';
import { Button } from '../Button.tsx';
import { Panel } from '../Panel.tsx';
import { Select } from '../Select.tsx';
import { importReposQuery, useRunners } from './api.ts';
import { repoLabel, type Candidate, type Import, type ImportRepo } from './types.ts';

const SOURCES = ['github', 'list', 'folders'] as const;
type Source = (typeof SOURCES)[number];
const sourceIcons = { github: 'GitBranch', list: 'FileText', folders: 'FolderOpen' };
const AGES = [0, 30, 180, 365];
const area = 'w-full rounded-control border border-border bg-bg p-3 font-mono text-sm';

interface Filters {
  text: string;
  owner: string;
  language: string;
  days: number;
  archived: boolean;
}

function matches({ repo, archived, pushed_at }: Candidate, filters: Filters, now: number) {
  if (archived && !filters.archived) return false;
  if (filters.owner && repo.owner !== filters.owner) return false;
  if (filters.language && repo.language !== filters.language) return false;
  if (filters.days && !(pushed_at && now - Date.parse(pushed_at) < filters.days * 86_400_000)) {
    return false;
  }
  return repoLabel(repo).toLowerCase().includes(filters.text.toLowerCase());
}

const unique = (values: (string | null)[]) =>
  [...new Set(values.filter((v): v is string => !!v))].sort((a, b) => a.localeCompare(b));

function Choice({
  candidates,
  selected,
  toggle,
}: {
  candidates: Candidate[];
  selected: Map<string, ImportRepo>;
  toggle: (repos: ImportRepo[], on: boolean) => void;
}) {
  const { t } = useTranslation('import');
  const [filters, setFilters] = useState<Filters>({
    text: '',
    owner: '',
    language: '',
    days: 0,
    archived: false,
  });
  const [now] = useState(() => Date.now());
  const set = (patch: Partial<Filters>) => setFilters({ ...filters, ...patch });
  const visible = candidates.filter((c) => matches(c, filters, now));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-48 flex-1 flex-col gap-1.5 text-sm font-medium">
          {t('filter.search')}
          <input
            type="search"
            className="min-h-11 rounded-control border border-border bg-bg px-3 font-normal"
            value={filters.text}
            onChange={(e) => set({ text: e.target.value })}
          />
        </label>
        <Select
          label={t('filter.owner')}
          value={filters.owner}
          onChange={(e) => set({ owner: e.target.value })}
        >
          <option value="">{t('filter.all')}</option>
          {unique(candidates.map((c) => c.repo.owner)).map((owner) => (
            <option key={owner}>{owner}</option>
          ))}
        </Select>
        <Select
          label={t('filter.language')}
          value={filters.language}
          onChange={(e) => set({ language: e.target.value })}
        >
          <option value="">{t('filter.all')}</option>
          {unique(candidates.map((c) => c.repo.language)).map((language) => (
            <option key={language}>{language}</option>
          ))}
        </Select>
        <Select
          label={t('filter.active')}
          value={filters.days}
          onChange={(e) => set({ days: Number(e.target.value) })}
        >
          {AGES.map((days) => (
            <option key={days} value={days}>
              {days ? t('filter.days', { count: days }) : t('filter.all')}
            </option>
          ))}
        </Select>
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            checked={filters.archived}
            onChange={(e) => set({ archived: e.target.checked })}
          />
          {t('filter.archived')}
        </label>
      </div>
      <Button
        variant="secondary"
        className="self-start"
        onClick={() =>
          toggle(
            visible.map((c) => c.repo),
            true,
          )
        }
      >
        {t('source.selectVisible', { count: visible.length })}
      </Button>
      <ul className="max-h-96 overflow-y-auto rounded-control border border-border">
        {visible.map(({ repo, imported, archived }) => (
          <li key={repo.key} className="border-b border-border last:border-0">
            <label className="flex min-h-11 flex-wrap items-center gap-2 px-3 py-1">
              <input
                type="checkbox"
                checked={selected.has(repo.key)}
                onChange={(e) => toggle([repo], e.target.checked)}
              />
              <span className="font-medium break-all">{repoLabel(repo)}</span>
              {repo.language && <span className="text-sm text-muted">{repo.language}</span>}
              {archived && <span className="text-sm text-muted">{t('source.archived')}</span>}
              {imported && (
                <span className="text-sm text-accent">
                  {t('source.imported', { name: imported })}
                </span>
              )}
            </label>
          </li>
        ))}
        {visible.length === 0 && <li className="p-3 text-muted">{t('source.none')}</li>}
      </ul>
    </div>
  );
}

export function SourceStep({ onCreated }: { onCreated: (id: string) => void }) {
  const { t } = useTranslation('import');
  const client = useQueryClient();
  const [source, setSource] = useState<Source>('github');
  const [chosenConnection, setConnection] = useState('');
  const [chosenRunner, setRunner] = useState('');
  const [text, setText] = useState('');
  const [selected, setSelected] = useState<Map<string, ImportRepo>>(new Map());
  const connections = useQuery({
    queryKey: ['connections'],
    queryFn: () => api<{ connections: PublicConnection[] }>('/connections'),
  });
  const github = connections.data?.connections.filter((c) => c.type === 'github') ?? [];
  const connection = chosenConnection || github[0]?.id || '';
  const runnerQuery = useRunners();
  const runners = runnerQuery.data?.filter((r) => r.status !== 'offline') ?? [];
  const runner = chosenRunner || runners[0]?.id || '';

  const toggle = (repos: ImportRepo[], on: boolean) =>
    setSelected((before) => {
      const next = new Map(before);
      for (const repo of repos) {
        if (on) next.set(repo.key, repo);
        else next.delete(repo.key);
      }
      return next;
    });

  const listed = useQuery({
    ...importReposQuery(connection),
    enabled: source === 'github' && !!connection,
  });
  const resolve = useMutation({
    mutationFn: () =>
      api<{ repos: ImportRepo[]; errors: { entry: string; reason: string }[] }>('/import/resolve', {
        method: 'POST',
        body: { connection_id: connection, text },
      }),
    onSuccess: ({ repos }) => toggle(repos, true),
  });
  const scan = useMutation({
    mutationFn: () =>
      api<{ root: string; repos: Candidate[] }>('/import/scan', {
        method: 'POST',
        body: { runner_id: runner },
      }),
  });
  const create = useMutation({
    mutationFn: () =>
      api<{ import: Import }>('/imports', {
        method: 'POST',
        body: { repos: [...selected.values()] },
      }),
    onSuccess: ({ import: created }) => {
      void client.invalidateQueries({ queryKey: ['imports'] });
      onCreated(created.id);
    },
  });
  const error =
    create.error ??
    (source === 'folders'
      ? (runnerQuery.error ?? scan.error)
      : (connections.error ?? (source === 'github' ? listed.error : resolve.error)));

  const connectionSelect = connections.isPending ? (
    <p role="status">{t('common:loading')}</p>
  ) : connections.error ? null : github.length === 0 ? (
    <div className="project-tool-note">
      <Glyph name="PlugZap" size={19} />
      <p>{t('source.noConnection')}</p>
      <Link className="project-tool-link" to="/settings" hash="settings-connections">
        {t('connections:title')} <Glyph name="ArrowRight" size={16} />
      </Link>
    </div>
  ) : (
    <Select
      label={t('source.connection')}
      value={connection}
      onChange={(e) => setConnection(e.target.value)}
    >
      {github.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </Select>
  );

  return (
    <Panel className="flex flex-col gap-4">
      <h2 className="project-tool-title">
        <Glyph name="GitFork" size={20} />
        {t('source.title')}
      </h2>
      <div role="group" aria-label={t('source.title')} className="import-sources">
        {SOURCES.map((value) => (
          <button
            type="button"
            key={value}
            aria-pressed={source === value}
            onClick={() => setSource(value)}
          >
            <Glyph name={sourceIcons[value]} size={16} />
            {t(`source.${value}`)}
          </button>
        ))}
      </div>

      {source === 'github' && (
        <>
          {connectionSelect}
          {listed.isFetching && <p role="status">{t('source.loading')}</p>}
          {listed.data && (
            <Choice candidates={listed.data.repos} selected={selected} toggle={toggle} />
          )}
        </>
      )}
      {source === 'list' && (
        <>
          {connectionSelect}
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            {t('source.listLabel')}
            <textarea
              className={area}
              rows={6}
              value={text}
              placeholder={t('source.listPlaceholder')}
              onChange={(e) => setText(e.target.value)}
            />
          </label>
          <Button
            variant="secondary"
            className="self-start"
            disabled={!connection || !text.trim() || resolve.isPending}
            onClick={() => resolve.mutate()}
          >
            {t('source.check')}
          </Button>
          {resolve.data?.errors.map((e) => (
            <p key={e.entry} role="alert" className="text-danger">
              {t(`source.entry.${e.reason}`, { entry: e.entry })}
            </p>
          ))}
        </>
      )}
      {source === 'folders' && (
        <>
          {runnerQuery.isPending ? (
            <p role="status">{t('common:loading')}</p>
          ) : runnerQuery.error ? null : runners.length === 0 ? (
            <div className="project-tool-note">
              <Glyph name="SquareTerminal" size={19} />
              <p>{t('progress.noRunner')}</p>
              <Link className="project-tool-link" to="/settings" hash="settings-runners">
                {t('runners:title')} <Glyph name="ArrowRight" size={16} />
              </Link>
            </div>
          ) : (
            <>
              <Select
                label={t('source.runner')}
                value={runner}
                onChange={(e) => setRunner(e.target.value)}
              >
                {runners.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
              <Button
                variant="secondary"
                className="self-start"
                disabled={!runner || scan.isPending}
                onClick={() => scan.mutate()}
              >
                <Glyph name="FolderOpen" size={16} /> {t('source.scan')}
              </Button>
            </>
          )}
          {scan.data && (
            <>
              <p className="text-sm text-muted">{t('source.root', { root: scan.data.root })}</p>
              <Choice candidates={scan.data.repos} selected={selected} toggle={toggle} />
            </>
          )}
        </>
      )}

      {error && (
        <p role="alert" className="text-danger">
          {errorText(t, error)}
        </p>
      )}
      {selected.size > 0 && (
        <ul aria-label={t('source.selected')} className="flex flex-wrap gap-2">
          {[...selected.values()].map((repo) => (
            <li key={repo.key}>
              <button
                type="button"
                className="min-h-11 cursor-pointer rounded-control bg-surface-2 px-3 text-sm break-all"
                aria-label={t('source.remove', { name: repoLabel(repo) })}
                onClick={() => toggle([repo], false)}
              >
                {repoLabel(repo)} ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <Button
        className="self-start"
        disabled={selected.size === 0 || create.isPending}
        onClick={() => create.mutate()}
      >
        {t('source.next', { count: selected.size })} <Glyph name="ArrowRight" size={16} />
      </Button>
    </Panel>
  );
}
