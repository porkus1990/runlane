import { queryOptions } from '@tanstack/react-query';
import type { Schedule } from '@werkbank/shared';
import { api } from '../../lib/api.ts';

export interface SchedulePreview {
  schedule: Schedule;
  /** German wording of a cron expression, if there is a simple one. */
  description: string | null;
  next: string[];
}

export interface ScheduleSettings {
  catch_up: boolean;
  timezone: string;
}

export const previewSchedule = (body: { text: string; tz?: string } | { schedule: Schedule }) =>
  api<SchedulePreview>('/schedule/preview', { method: 'POST', body });

export const storedPreviewQuery = (schedule: Schedule) =>
  queryOptions({
    queryKey: ['schedule', 'preview', schedule],
    queryFn: () => previewSchedule({ schedule }),
  });

export const scheduleSettingsQuery = queryOptions({
  queryKey: ['schedule', 'settings'],
  queryFn: () => api<ScheduleSettings>('/schedule'),
});
