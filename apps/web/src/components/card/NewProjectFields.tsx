import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { JsonRecord, PublicConnection } from '@runlane/shared';
import { api } from '../../lib/api.ts';
import { Select } from '../Select.tsx';
import { TextField } from './TextField.tsx';

export const HOSTED_TYPES = ['github', 'gitea', 'gitlab'];

export const useGitConnections = () =>
  useQuery({
    queryKey: ['connections'],
    queryFn: () => api<{ connections: PublicConnection[] }>('/connections'),
    select: (data) => data.connections.filter((c) => HOSTED_TYPES.includes(c.type)),
  });

/** Form of a "new project" card (PLAN 10.2); the idea itself is the card's text. */
export function NewProjectFields({
  cardId,
  fields,
  onSave,
}: {
  cardId: string;
  fields: JsonRecord;
  onSave: (next: JsonRecord) => unknown;
}) {
  const { t } = useTranslation('newProject');
  const connections = useGitConnections();
  const text = (key: string) => (typeof fields[key] === 'string' ? (fields[key] as string) : '');
  const set = (patch: JsonRecord) => onSave({ ...fields, ...patch });
  const template = text('template') || 'agent';

  return (
    <fieldset className="grid gap-3 sm:grid-cols-2">
      <legend className="mb-2 font-semibold">{t('title')}</legend>
      <TextField
        label={t('name')}
        draftKey={cardId + ':name'}
        hint={t('nameHint')}
        value={text('name')}
        maxLength={100}
        onSave={(name) => set({ name: name.trim() })}
      />
      <Select
        label={t('connection')}
        value={text('connection_id')}
        onChange={(e) => set({ connection_id: e.target.value })}
      >
        <option value="">{t('default')}</option>
        {connections.data?.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </Select>
      <TextField
        label={t('owner')}
        draftKey={cardId + ':owner'}
        hint={t('ownerHint')}
        value={text('owner')}
        onSave={(owner) => set({ owner: owner.trim() })}
      />
      <Select
        label={t('visibility')}
        value={fields.private === undefined ? '' : String(fields.private)}
        onChange={(e) =>
          set({ private: e.target.value === '' ? undefined : e.target.value === 'true' })
        }
      >
        <option value="">{t('default')}</option>
        <option value="true">{t('private')}</option>
        <option value="false">{t('public')}</option>
      </Select>
      <Select
        label={t('template')}
        value={template}
        onChange={(e) => set({ template: e.target.value })}
      >
        <option value="agent">{t('templates.agent')}</option>
        <option value="empty">{t('templates.empty')}</option>
        <option value="repo">{t('templates.repo')}</option>
      </Select>
      {template === 'repo' && (
        <TextField
          label={t('templateRepo')}
          draftKey={cardId + ':template_repo'}
          hint={t('templateRepoHint')}
          value={text('template_repo')}
          onSave={(value) => set({ template_repo: value.trim() })}
        />
      )}
      <TextField
        label={t('path')}
        draftKey={cardId + ':path'}
        hint={t('pathHint')}
        value={text('path')}
        onSave={(path) => set({ path: path.trim() })}
      />
    </fieldset>
  );
}
