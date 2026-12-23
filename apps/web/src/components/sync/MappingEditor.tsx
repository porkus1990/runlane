import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { COLUMN_ROLES, SYNC_CARD_FIELDS, type Column, type SyncMapping } from '@runlane/shared';
import { meQuery } from '../../lib/auth.ts';
import {
  addField,
  addStatus,
  cleanMapping,
  fieldTargetOf,
  fieldTargetValue,
  formatNameList,
  mappingProblems,
  parseNameList,
  removeAt,
  replaceAt,
  sameMapping,
  shadowedWritable,
  statusTargetOf,
  statusTargetValue,
  triggerStatusRows,
} from '../../sync/mapping.ts';
import { Button } from '../Button.tsx';
import { useConfirm } from '../ConfirmDialog.tsx';
import { Field } from '../Field.tsx';
import { Select } from '../Select.tsx';

/** A list of names, one per line; edited as text and parsed when saved. */
function NameList({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: string[];
  onChange: (names: string[]) => void;
}) {
  const [text, setText] = useState(formatNameList(value));
  return (
    <div className="flex flex-col gap-1.5">
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        {label}
        <textarea
          className="min-h-20 w-full min-w-0 rounded-control border border-border bg-bg px-3 py-2 font-mono text-sm font-normal"
          rows={3}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            onChange(parseNameList(e.target.value));
          }}
        />
      </label>
      <p className="text-sm text-muted">{hint}</p>
    </div>
  );
}

/**
 * Editor of the mapping of one link: status value -> column, external field -> card field, writable and protected
 * lists. `allow_trigger_columns` is a switch only the owner sees as editable (the server refuses it otherwise).
 */
export function MappingEditor({
  mapping,
  columns,
  readOnly,
  saving,
  onSave,
}: {
  mapping: SyncMapping;
  columns: Column[];
  readOnly: boolean;
  saving: boolean;
  onSave: (mapping: SyncMapping) => void;
}) {
  const { t } = useTranslation('sync');
  const { ask, dialog } = useConfirm();
  const isOwner = useQuery(meQuery).data?.role === 'owner';
  const [draft, setDraft] = useState<SyncMapping>(mapping);
  const [custom, setCustom] = useState<Record<number, boolean>>(() =>
    Object.fromEntries(mapping.fields.map((f, i) => [i, 'custom' in f.target])),
  );
  const problems = mappingProblems(draft, columns);
  const shadowed = shadowedWritable(draft);
  const triggerRows = triggerStatusRows(draft, columns);
  const dirty = !sameMapping(draft, mapping);

  const problemText = (p: ReturnType<typeof mappingProblems>[number]) =>
    t(`mapping.problems.${p.code}`, {
      n: 'index' in p ? p.index + 1 : 0,
      name: 'name' in p ? p.name : '',
    });

  const setTrigger = async (on: boolean) => {
    if (
      on &&
      !(await ask({
        message: t('mapping.confirmTrigger'),
        confirmLabel: t('mapping.confirmTriggerLabel'),
      }))
    )
      return;
    setDraft({ ...draft, allow_trigger_columns: on });
  };

  return (
    <fieldset disabled={readOnly} className="flex flex-col gap-4 border-0 p-0">
      <legend className="sr-only">{t('mapping.title')}</legend>
      <Field
        label={t('mapping.statusField')}
        hint={t('mapping.statusFieldHint')}
        value={draft.status_field ?? ''}
        maxLength={200}
        onChange={(e) => setDraft({ ...draft, status_field: e.target.value })}
      />

      <section className="flex flex-col gap-2">
        <h5 className="text-sm font-semibold">{t('mapping.statuses')}</h5>
        {draft.statuses.map((row, index) => (
          <div key={index} className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <Field
              label={t('mapping.statusExternal', { n: index + 1 })}
              value={row.external}
              maxLength={200}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  statuses: replaceAt(draft.statuses, index, { ...row, external: e.target.value }),
                })
              }
            />
            <Select
              label={t('mapping.statusTarget', { n: index + 1 })}
              value={statusTargetValue(row.target)}
              onChange={(e) => {
                const target = statusTargetOf(e.target.value);
                if (target)
                  setDraft({
                    ...draft,
                    statuses: replaceAt(draft.statuses, index, { ...row, target }),
                  });
              }}
            >
              {COLUMN_ROLES.map((role) => (
                <option key={role} value={`role:${role}`}>
                  {t('mapping.roleOption', { role: t(`mapping.roleNames.${role}`) })}
                </option>
              ))}
              {columns.map((column) => (
                <option key={column.id} value={`column:${column.id}`}>
                  {t('mapping.columnOption', { name: column.name })}
                </option>
              ))}
              {'column_id' in row.target &&
                !columns.some((c) => c.id === (row.target as { column_id: string }).column_id) && (
                  <option value={statusTargetValue(row.target)}>
                    {(row.target as { column_id: string }).column_id}
                  </option>
                )}
            </Select>
            <Button
              variant="ghost"
              aria-label={t('mapping.removeStatus', { n: index + 1 })}
              onClick={() => setDraft({ ...draft, statuses: removeAt(draft.statuses, index) })}
            >
              ×
            </Button>
          </div>
        ))}
        <div>
          <Button variant="secondary" onClick={() => setDraft(addStatus(draft))}>
            {t('mapping.addStatus')}
          </Button>
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h5 className="text-sm font-semibold">{t('mapping.fields')}</h5>
        {draft.fields.map((row, index) => {
          const isCustom = custom[index] ?? 'custom' in row.target;
          return (
            <div
              key={index}
              className="grid grid-cols-1 items-end gap-2 sm:grid-cols-[1fr_1fr_auto]"
            >
              <Field
                label={t('mapping.fieldExternal', { n: index + 1 })}
                value={row.external}
                maxLength={200}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    fields: replaceAt(draft.fields, index, { ...row, external: e.target.value }),
                  })
                }
              />
              <div className="flex flex-col gap-2">
                <Select
                  label={t('mapping.fieldTarget', { n: index + 1 })}
                  value={isCustom ? 'custom' : fieldTargetValue(row.target)}
                  onChange={(e) => {
                    const toCustom = e.target.value === 'custom';
                    setCustom({ ...custom, [index]: toCustom });
                    const target = toCustom
                      ? { custom: row.external || 'custom' }
                      : fieldTargetOf(e.target.value);
                    if (target)
                      setDraft({
                        ...draft,
                        fields: replaceAt(draft.fields, index, { ...row, target }),
                      });
                  }}
                >
                  {SYNC_CARD_FIELDS.map((f) => (
                    <option key={f} value={`field:${f}`}>
                      {t(`mapping.cardFields.${f}`)}
                    </option>
                  ))}
                  <option value="custom">{t('mapping.custom')}</option>
                </Select>
                {isCustom && (
                  <Field
                    label={t('mapping.fieldCustom', { n: index + 1 })}
                    value={'custom' in row.target ? row.target.custom : ''}
                    maxLength={200}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        fields: replaceAt(draft.fields, index, {
                          ...row,
                          target: { custom: e.target.value },
                        }),
                      })
                    }
                  />
                )}
              </div>
              <Button
                variant="ghost"
                aria-label={t('mapping.removeField', { n: index + 1 })}
                onClick={() => {
                  setDraft({ ...draft, fields: removeAt(draft.fields, index) });
                  setCustom({});
                }}
              >
                ×
              </Button>
            </div>
          );
        })}
        <div>
          <Button variant="secondary" onClick={() => setDraft(addField(draft))}>
            {t('mapping.addField')}
          </Button>
        </div>
      </section>

      <NameList
        label={t('mapping.writable')}
        hint={t('mapping.writableHint')}
        value={draft.writable}
        onChange={(writable) => setDraft({ ...draft, writable })}
      />
      <NameList
        label={t('mapping.protected')}
        hint={t('mapping.protectedHint')}
        value={draft.protected}
        onChange={(list) => setDraft({ ...draft, protected: list })}
      />
      {shadowed.length > 0 && (
        <p role="status" className="text-sm text-warning">
          {t('mapping.shadowed', { names: shadowed.join(', ') })}
        </p>
      )}

      <section className="flex flex-col gap-2">
        {isOwner && !readOnly ? (
          <label className="flex min-h-11 items-center gap-3">
            <input
              type="checkbox"
              className="size-5"
              checked={draft.allow_trigger_columns}
              onChange={(e) => void setTrigger(e.target.checked)}
            />
            {t('mapping.trigger')}
          </label>
        ) : (
          <>
            <p className="text-sm">
              {t('mapping.triggerState', {
                state: draft.allow_trigger_columns
                  ? t('mapping.triggerOn')
                  : t('mapping.triggerOff'),
              })}
            </p>
            <p className="text-sm text-muted">{t('mapping.triggerOwnerOnly')}</p>
          </>
        )}
        <p className="text-sm text-warning">{t('mapping.triggerWarning')}</p>
        {triggerRows.length > 0 && !draft.allow_trigger_columns && (
          <p role="status" className="text-sm text-danger">
            {t('mapping.triggerRows')}
          </p>
        )}
      </section>

      {problems.length > 0 && (
        <ul role="alert" className="list-disc pl-5 text-sm text-danger">
          {problems.map((p, i) => (
            <li key={i}>{problemText(p)}</li>
          ))}
        </ul>
      )}
      {!readOnly && (
        <div>
          <Button
            disabled={saving || !dirty || problems.length > 0}
            onClick={() => onSave(cleanMapping(draft))}
          >
            {t('mapping.save')}
          </Button>
        </div>
      )}
      {dialog}
    </fieldset>
  );
}
