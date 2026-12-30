import { CARD_KINDS, CARD_PRIORITIES, COLUMN_ROLES } from '@runlane/shared';
import { Icon } from '../Icon.tsx';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { DUE_FILTERS } from '../../board/due.ts';
import { NO_FILTERS, type Filters } from '../../board/filters.ts';
import { Button } from '../Button.tsx';
import { Select } from '../Select.tsx';

export function FilterBar({
  project,
  actions,
  filters,
  labels,
  onChange,
}: {
  project: ReactNode;
  actions: ReactNode;
  filters: Filters;
  labels: string[];
  onChange: (filters: Filters) => void;
}) {
  const { t } = useTranslation('board');
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState(false);
  // Only what the person set; the object also carries what the filters are computed with.
  const active = (Object.keys(NO_FILTERS) as (keyof Filters)[]).filter(
    (key) => key !== 'q' && filters[key],
  ).length;
  const set = (patch: Partial<Filters>) => onChange({ ...filters, ...patch });
  const options = <T extends string>(values: readonly T[], label: (value: T) => string) => (
    <>
      <option value="">{t('filter.all')}</option>
      {values.map((value) => (
        <option key={value} value={value}>
          {label(value)}
        </option>
      ))}
    </>
  );

  return (
    <div className="flex flex-col gap-2 px-4 md:px-6 md:py-2">
      <div className="flex flex-wrap items-center gap-1 sm:gap-2">
        {project}
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1 text-sm sm:gap-2 xl:contents">
          <button
            className="tool sm:hidden"
            aria-label={t('filter.toggleSearch')}
            aria-expanded={search}
            onClick={() => setSearch(!search)}
          >
            <Icon name="search" />
            {filters.q && <span className="size-2 rounded-full bg-accent" />}
          </button>
          <div className="hidden sm:flex max-w-full items-center gap-2 px-3 xl:ml-auto rounded-control border border-border bg-surface text-muted">
            <Icon name="search" />
            <input
              type="search"
              aria-label={t('filter.search')}
              placeholder={t('filter.search')}
              value={filters.q}
              onChange={(e) => set({ q: e.target.value })}
              className="h-11 w-24 min-w-0 md:w-36 lg:w-48 text-text"
            />
          </div>
          <button
            className="tool"
            aria-label={active ? t('filter.active', { count: active }) : t('filter.button')}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <Icon name="filter" />
            <span className="hidden sm:inline">{t('filter.button')}</span>
            {active || null}
          </button>
          {actions}
        </div>
      </div>
      {search && (
        <div className="sm:hidden">
          <input
            type="search"
            autoFocus
            aria-label={t('filter.search')}
            placeholder={t('filter.search')}
            value={filters.q}
            onChange={(e) => set({ q: e.target.value })}
            className="min-h-11 w-full min-w-0 rounded-control border border-border bg-surface px-3"
          />
        </div>
      )}
      {open && (
        <div className="grid max-h-[34dvh] overflow-y-auto grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap">
          <Select
            label={t('filter.label')}
            value={filters.label}
            onChange={(e) => set({ label: e.target.value })}
          >
            {options(labels, (value) => value)}
          </Select>
          <Select
            label={t('filter.kind')}
            value={filters.kind}
            onChange={(e) => set({ kind: e.target.value as Filters['kind'] })}
          >
            {options(CARD_KINDS, (value) => t(`kind.${value}`))}
          </Select>
          <Select
            label={t('filter.status')}
            value={filters.role}
            onChange={(e) => set({ role: e.target.value as Filters['role'] })}
          >
            {options(COLUMN_ROLES, (value) => t(`role.${value}`))}
          </Select>
          <Select
            label={t('filter.priority')}
            value={filters.priority}
            onChange={(e) => set({ priority: e.target.value as Filters['priority'] })}
          >
            {options(CARD_PRIORITIES, (value) => t(`priority.${value}`))}
          </Select>
          <Select
            label={t('filter.due')}
            value={filters.due}
            disabled={filters.archived}
            onChange={(e) => set({ due: e.target.value as Filters['due'] })}
          >
            {options(DUE_FILTERS, (value) => t(`filter.dueOption.${value}`))}
          </Select>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              className="size-5"
              checked={filters.agentOnly}
              onChange={(e) => set({ agentOnly: e.target.checked })}
            />
            {t('filter.agentOnly')}
          </label>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              className="size-5"
              checked={filters.mine}
              onChange={(e) => set({ mine: e.target.checked })}
            />
            {t('filter.mine')}
          </label>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              className="size-5"
              checked={filters.archived}
              onChange={(e) => set({ archived: e.target.checked })}
            />
            {t('filter.archived')}
          </label>
          <Button variant="ghost" onClick={() => onChange(NO_FILTERS)}>
            {t('filter.reset')}
          </Button>
        </div>
      )}
    </div>
  );
}
