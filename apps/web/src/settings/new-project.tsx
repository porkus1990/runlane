import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';
import { useGitConnections } from '../components/card/NewProjectFields.tsx';
import { TextField } from '../components/card/TextField.tsx';
import { Select } from '../components/Select.tsx';
import { api, errorText } from '../lib/api.ts';

interface Defaults {
  connection_id: string | null;
  owner: string;
  private: boolean;
}

const queryKey = ['new-project-settings'];

function NewProjectSettings() {
  const { t } = useTranslation('newProject');
  const client = useQueryClient();
  const connections = useGitConnections();
  const defaults = useQuery({ queryKey, queryFn: () => api<Defaults>('/new-project-settings') });
  const save = useMutation({
    mutationFn: (body: Defaults) => api<Defaults>('/new-project-settings', { method: 'PUT', body }),
    onSuccess: (data) => client.setQueryData(queryKey, data),
  });
  const current = defaults.data;
  if (!current) return null;
  const set = (patch: Partial<Defaults>) => save.mutate({ ...current, ...patch });

  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <Select
        label={t('connection')}
        value={current.connection_id ?? ''}
        onChange={(e) => set({ connection_id: e.target.value || null })}
      >
        <option value="">{t('onlyOne')}</option>
        {connections.data?.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </Select>
      <TextField
        label={t('owner')}
        hint={t('ownerHint')}
        value={current.owner}
        onSave={(owner) => set({ owner: owner.trim() })}
      />
      <Select
        label={t('visibility')}
        value={String(current.private)}
        onChange={(e) => set({ private: e.target.value === 'true' })}
      >
        <option value="true">{t('private')}</option>
        <option value="false">{t('public')}</option>
      </Select>
      <p className="text-sm text-muted sm:col-span-3">{t('hooksHint')}</p>
      {save.error && (
        <p role="alert" className="text-danger sm:col-span-3">
          {errorText(t, save.error)}
        </p>
      )}
    </div>
  );
}

export default defineSection({
  titleKey: 'newProject:title',
  order: 60,
  component: NewProjectSettings,
});
