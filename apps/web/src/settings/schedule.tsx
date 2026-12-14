import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';
import { scheduleSettingsQuery, type ScheduleSettings } from '../components/schedule/api.ts';
import { api, errorText } from '../lib/api.ts';

function Schedule() {
  const { t } = useTranslation('schedule');
  const client = useQueryClient();
  const settings = useQuery(scheduleSettingsQuery);
  // The box follows the click at once; the server answer comes later.
  const [clicked, setClicked] = useState<boolean | null>(null);
  const save = useMutation({
    mutationFn: (catch_up: boolean) =>
      api<ScheduleSettings>('/schedule', { method: 'PATCH', body: { catch_up } }),
    onSuccess: (data) => client.setQueryData(scheduleSettingsQuery.queryKey, data),
    onSettled: () => setClicked(null),
  });
  if (!settings.data) return null;
  return (
    <>
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          className="size-5"
          checked={clicked ?? settings.data.catch_up}
          onChange={(e) => {
            setClicked(e.target.checked);
            save.mutate(e.target.checked);
          }}
        />
        {t('catchUp')}
      </label>
      <p className="text-sm text-muted">{t('catchUpHint')}</p>
      {save.error && (
        <p role="alert" className="text-danger">
          {errorText(t, save.error)}
        </p>
      )}
    </>
  );
}

export default defineSection({ titleKey: 'schedule:title', order: 50, component: Schedule });
