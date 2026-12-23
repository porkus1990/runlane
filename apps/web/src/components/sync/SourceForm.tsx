import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { SYNC_NEW_BOARD_BEHAVIORS, type PublicConnection } from '@runlane/shared';
import { api, errorText } from '../../lib/api.ts';
import {
  buildConfig,
  initialValues,
  specsOf,
  type FieldError,
  type FormValues,
} from '../../sync/schema-form.ts';
import { sourcesQuery, type Connector, type Source } from '../../sync/api.ts';
import { Button } from '../Button.tsx';
import { Dialog } from '../Dialog.tsx';
import { Field } from '../Field.tsx';
import { Select } from '../Select.tsx';
import { SchemaForm } from './SchemaForm.tsx';

/** Create or edit a source: the configuration form comes from the connector's JSON Schema. */
export function SourceForm({
  connectors,
  source,
  onClose,
}: {
  connectors: Connector[];
  source?: Source;
  onClose: () => void;
}) {
  const { t } = useTranslation('sync');
  const client = useQueryClient();
  const editing = Boolean(source);
  const [name, setName] = useState(source?.name ?? '');
  const [connectorName, setConnectorName] = useState(
    source?.connector ?? connectors[0]?.name ?? '',
  );
  const connector = connectors.find((c) => c.name === connectorName);
  const specs = useMemo(() => specsOf(connector?.config_schema), [connector]);
  const [values, setValues] = useState<FormValues>(() => initialValues(specs, source?.config));
  const [errors, setErrors] = useState<Record<string, FieldError>>({});
  const [connectionId, setConnectionId] = useState(source?.connection_id ?? '');
  const [schedule, setSchedule] = useState(source?.schedule ?? '');
  const [newBoards, setNewBoards] = useState(source?.new_boards ?? 'propose');
  const [status, setStatus] = useState<'active' | 'paused'>(
    source?.status === 'paused' ? 'paused' : 'active',
  );
  const connections = useQuery({
    queryKey: ['connections'],
    queryFn: () => api<{ connections: PublicConnection[] }>('/connections'),
  });

  const save = useMutation({
    mutationFn: (config: Record<string, unknown>) => {
      const body = {
        name: name.trim(),
        config,
        connection_id: connectionId || null,
        schedule: schedule.trim() || null,
        new_boards: newBoards,
      };
      return source
        ? api(`/sync/sources/${source.id}`, { method: 'PATCH', body: { ...body, status } })
        : api('/sync/sources', { method: 'POST', body: { ...body, connector: connectorName } });
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: sourcesQuery.queryKey });
      onClose();
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const result = buildConfig(specs, values);
    setErrors(result.errors);
    if (Object.keys(result.errors).length > 0) return;
    save.mutate(result.config);
  };

  return (
    <Dialog
      title={editing ? t('sourceForm.titleEdit') : t('sourceForm.titleNew')}
      onClose={onClose}
    >
      <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
        <Field
          label={t('sourceForm.name')}
          value={name}
          required
          maxLength={100}
          data-autofocus
          onChange={(e) => setName(e.target.value)}
        />
        <Select
          label={t('sourceForm.connector')}
          value={connectorName}
          disabled={editing}
          onChange={(e) => {
            const next = connectors.find((c) => c.name === e.target.value);
            setConnectorName(e.target.value);
            setValues(initialValues(specsOf(next?.config_schema)));
            setErrors({});
          }}
        >
          {connectors.map((c) => (
            <option key={c.name} value={c.name}>
              {c.title}
            </option>
          ))}
        </Select>
        <fieldset className="flex flex-col gap-3 rounded-control border border-border p-3">
          <legend className="px-1 text-sm font-medium">{t('sourceForm.configuration')}</legend>
          {specs.length === 0 ? (
            <p className="text-sm text-muted">{t('sourceForm.noConfiguration')}</p>
          ) : (
            <SchemaForm specs={specs} values={values} errors={errors} onChange={setValues} />
          )}
        </fieldset>
        <Select
          label={t('sourceForm.connection')}
          value={connectionId}
          onChange={(e) => setConnectionId(e.target.value)}
        >
          <option value="">{t('sourceForm.noConnection')}</option>
          {connections.data?.connections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name} ({c.type})
            </option>
          ))}
        </Select>
        <p className="-mt-2 text-sm text-muted">{t('sourceForm.connectionHint')}</p>
        <Field
          label={t('sourceForm.schedule')}
          hint={t('sourceForm.scheduleHint')}
          value={schedule}
          maxLength={100}
          onChange={(e) => setSchedule(e.target.value)}
        />
        <Select
          label={t('sourceForm.newBoards')}
          value={newBoards}
          onChange={(e) => setNewBoards(e.target.value as typeof newBoards)}
        >
          {SYNC_NEW_BOARD_BEHAVIORS.map((value) => (
            <option key={value} value={value}>
              {t(`newBoards.${value}`)}
            </option>
          ))}
        </Select>
        <p className="-mt-2 text-sm text-muted">{t('sourceForm.newBoardsHint')}</p>
        {editing && (
          <Select
            label={t('sourceForm.status')}
            value={status}
            onChange={(e) => setStatus(e.target.value as typeof status)}
          >
            <option value="active">{t('status.active')}</option>
            <option value="paused">{t('status.paused')}</option>
          </Select>
        )}
        {Object.keys(errors).length > 0 && (
          <p role="alert" className="text-danger">
            {t('sourceForm.fixErrors')}
          </p>
        )}
        {save.error && (
          <p role="alert" className="text-danger">
            {errorText(t, save.error)}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('sourceForm.cancel')}
          </Button>
          <Button type="submit" disabled={save.isPending || !connector || !name.trim()}>
            {t('sourceForm.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
