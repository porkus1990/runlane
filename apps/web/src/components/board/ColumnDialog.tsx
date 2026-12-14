import {
  APPROVAL_LEVELS,
  CARD_KINDS,
  COLUMN_ROLES,
  type ApprovalLevel,
  type CardKind,
  type Column,
  type ColumnRole,
  type ColumnTrigger,
} from '@werkbank/shared';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useColumnChange, type ColumnChange } from '../../board/api.ts';
import { neighbours } from '../../board/move.ts';
import { ApiRequestError, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Dialog } from '../Dialog.tsx';
import { Field } from '../Field.tsx';
import { ModelSelect } from '../models/ModelSelect.tsx';
import { ExecutorSelect } from '../models/ExecutorSelect.tsx';
import { Select } from '../Select.tsx';

/** Creates a column (`column: null`) or edits name, role, limit and trigger, moves and deletes it. */
export function ColumnDialog({
  slug,
  columns,
  column,
  cardCount,
  onClose,
}: {
  slug: string;
  columns: Column[];
  column: Column | null;
  cardCount: number;
  onClose: () => void;
}) {
  const { t } = useTranslation('board');
  const change = useColumnChange(slug);
  const [name, setName] = useState(column?.name ?? '');
  const [role, setRole] = useState<ColumnRole>(column?.role ?? 'custom');
  const [limit, setLimit] = useState(column?.wip_limit?.toString() ?? '');
  const [collapsed, setCollapsed] = useState(column?.collapsed ?? false);
  const [trigger, setTrigger] = useState<ColumnTrigger>(column?.trigger ?? { on_enter: 'none' });
  const others = columns.filter((c) => c.id !== column?.id);
  const [moveTo, setMoveTo] = useState(others[0]?.id ?? '');
  const [deleting, setDeleting] = useState(false);
  // The board only knows active cards; the server also counts archived ones.
  const notEmpty =
    change.error instanceof ApiRequestError && change.error.code === 'board.column_not_empty';
  const needsTarget = cardCount > 0 || notEmpty;

  const run = (value: ColumnChange, close = true) =>
    change.mutate(value, { onSuccess: close ? onClose : undefined });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const starts = trigger.on_enter === 'start_run';
    const input = {
      name: name.trim(),
      role,
      wip_limit: limit ? Number(limit) : null,
      collapsed,
      trigger: starts ? trigger : null,
    };
    run(column ? { type: 'update', id: column.id, patch: input } : { type: 'create', input });
  };

  const move = (step: -1 | 1) => {
    const order = columns.map((c) => c.id);
    const from = order.indexOf(column!.id);
    order.splice(from, 1);
    order.splice(from + step, 0, column!.id);
    run({ type: 'move', id: column!.id, ...neighbours(order, column!.id) }, false);
  };
  const position = columns.findIndex((c) => c.id === column?.id);

  const set = (patch: { [K in keyof ColumnTrigger]?: ColumnTrigger[K] | undefined }) =>
    setTrigger(
      (current) =>
        Object.fromEntries(
          Object.entries({ ...current, ...patch }).filter(([, v]) => v !== undefined),
        ) as ColumnTrigger,
    );
  const toggleKind = (kind: CardKind, on: boolean) => {
    const kinds = CARD_KINDS.filter((k) =>
      k === kind ? on : (trigger.only_kinds ?? []).includes(k),
    );
    set({ only_kinds: kinds.length ? [...kinds] : undefined });
  };

  return (
    <Dialog
      title={column ? t('column.editTitle', { name: column.name }) : t('column.new')}
      onClose={onClose}
    >
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field
          label={t('column.name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={80}
          required
          data-autofocus
        />
        <Select
          label={t('column.role')}
          value={role}
          onChange={(e) => setRole(e.target.value as ColumnRole)}
        >
          {COLUMN_ROLES.map((value) => (
            <option key={value} value={value}>
              {t(`role.${value}`)}
            </option>
          ))}
        </Select>
        <Select
          label={t('column.trigger')}
          value={trigger.on_enter}
          onChange={(e) => set({ on_enter: e.target.value as ColumnTrigger['on_enter'] })}
        >
          <option value="none">{t('trigger.none')}</option>
          <option value="start_run">{t('trigger.start_run')}</option>
        </Select>
        {trigger.on_enter === 'start_run' && (
          <fieldset className="flex flex-col gap-3 rounded-control border border-border p-3">
            <legend className="px-1 text-sm font-medium">{t('trigger.details')}</legend>
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                className="size-5"
                checked={trigger.require_ready ?? false}
                onChange={(e) => set({ require_ready: e.target.checked })}
              />
              {t('trigger.requireReady')}
            </label>
            <div className="flex flex-col">
              <span className="text-sm font-medium">{t('trigger.onlyKinds')}</span>
              <div className="flex flex-wrap gap-x-4">
                {CARD_KINDS.map((kind) => (
                  <label key={kind} className="flex min-h-11 items-center gap-2">
                    <input
                      type="checkbox"
                      className="size-5"
                      checked={trigger.only_kinds?.includes(kind) ?? false}
                      onChange={(e) => toggleKind(kind, e.target.checked)}
                    />
                    {t(`kind.${kind}`)}
                  </label>
                ))}
              </div>
            </div>
            <ExecutorSelect
              label={t('trigger.executor')}
              value={trigger.executor ?? ''}
              model={trigger.model}
              onChange={(executor, reset) =>
                set({ executor: executor || undefined, ...(reset ? { model: undefined } : {}) })
              }
            />
            <ModelSelect
              label={t('trigger.model')}
              executor={trigger.executor}
              value={trigger.model ?? ''}
              onChange={(model) => set({ model: model || undefined })}
            />
            <Select
              label={t('trigger.approval')}
              value={trigger.approval_level ?? ''}
              onChange={(e) =>
                set({ approval_level: (e.target.value || undefined) as ApprovalLevel | undefined })
              }
            >
              <option value="">{t('trigger.default')}</option>
              {APPROVAL_LEVELS.map((value) => (
                <option key={value} value={value}>
                  {t(`approval.${value}`)}
                </option>
              ))}
            </Select>
          </fieldset>
        )}
        <Field
          label={t('column.limit')}
          hint={t('column.limitHint')}
          type="number"
          min={1}
          value={limit}
          onChange={(e) => setLimit(e.target.value)}
        />
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            className="size-5"
            checked={collapsed}
            onChange={(e) => setCollapsed(e.target.checked)}
          />
          {t('column.collapsed')}
        </label>
        {change.error && !notEmpty && (
          <p role="alert" className="text-danger">
            {errorText(t, change.error)}
          </p>
        )}
        <Button type="submit" disabled={change.isPending}>
          {column ? t('column.save') : t('column.create')}
        </Button>
      </form>

      {column && (
        <div className="flex flex-col gap-3 border-t border-border pt-4">
          <div className="flex gap-2">
            <Button variant="secondary" disabled={position <= 0} onClick={() => move(-1)}>
              {t('column.left')}
            </Button>
            <Button
              variant="secondary"
              disabled={position >= columns.length - 1}
              onClick={() => move(1)}
            >
              {t('column.right')}
            </Button>
          </div>
          {others.length === 0 ? null : !deleting ? (
            <Button variant="ghost" className="text-danger" onClick={() => setDeleting(true)}>
              {t('column.delete')}
            </Button>
          ) : (
            <>
              {needsTarget && (
                <Select
                  label={t('column.moveTo')}
                  value={moveTo}
                  onChange={(e) => setMoveTo(e.target.value)}
                >
                  {others.map((other) => (
                    <option key={other.id} value={other.id}>
                      {other.name}
                    </option>
                  ))}
                </Select>
              )}
              <Button
                variant="secondary"
                className="text-danger"
                disabled={change.isPending}
                onClick={() =>
                  run({ type: 'delete', id: column.id, move_to: needsTarget ? moveTo : null })
                }
              >
                {t('column.confirmDelete')}
              </Button>
            </>
          )}
        </div>
      )}
    </Dialog>
  );
}
