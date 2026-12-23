import { useQuery } from '@tanstack/react-query';
import {
  DEFAULT_MAX_OPEN_CHILDREN,
  DEFAULT_SCHEDULE_OVERLAP,
  scheduleOverlapSchema,
  type Schedule,
} from '@runlane/shared';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../Button.tsx';
import { Field } from '../Field.tsx';
import { storedPreviewQuery } from '../schedule/api.ts';
import { FromText } from '../schedule/FromText.tsx';
import { Preview } from '../schedule/Preview.tsx';
import { Select } from '../Select.tsx';
import { fromLocalInput, toLocalInput } from './values.ts';

type Mode = 'none' | 'text' | 'at' | 'cron';

/** Point in time or cron expression (PLAN 7.3), typed directly or as a German sentence. */
export function ScheduleFields({
  schedule,
  onSave,
}: {
  schedule: Schedule | null;
  onSave: (next: Schedule | null) => void;
}) {
  const { t } = useTranslation('card');
  const stored: Mode = !schedule ? 'none' : 'at' in schedule ? 'at' : 'cron';
  const [mode, setMode] = useState<Mode>(stored);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const text = (name: string) => String(data.get(name) ?? '').trim();
    if (mode === 'at') onSave({ at: fromLocalInput(text('at'))! });
    else {
      onSave({
        cron: text('cron'),
        tz: text('tz'),
        until: fromLocalInput(text('until')),
        overlap: scheduleOverlapSchema.catch(DEFAULT_SCHEDULE_OVERLAP).parse(text('overlap')),
        max_open_children: Math.min(
          20,
          Math.max(1, Math.trunc(Number(text('max_open_children'))) || DEFAULT_MAX_OPEN_CHILDREN),
        ),
      });
    }
  };
  const cron = schedule && 'cron' in schedule ? schedule : null;

  return (
    <div className="flex flex-col gap-3">
      <Select
        label={t('schedule.mode')}
        value={mode}
        onChange={(e) => {
          const next = e.target.value as Mode;
          setMode(next);
          if (next === 'none' && schedule) onSave(null);
        }}
      >
        <option value="none">{t('schedule.none')}</option>
        <option value="text">{t('schedule.text')}</option>
        <option value="at">{t('schedule.at')}</option>
        <option value="cron">{t('schedule.cron')}</option>
      </Select>
      {mode === 'text' && <FromText onSave={onSave} />}
      {(mode === 'at' || mode === 'cron') && (
        <form onSubmit={submit} className="flex flex-col gap-3">
          {mode === 'at' && (
            <Field
              label={t('schedule.time')}
              name="at"
              type="datetime-local"
              required
              defaultValue={schedule && 'at' in schedule ? toLocalInput(schedule.at) : ''}
            />
          )}
          {mode === 'cron' && (
            <>
              <Field
                label={t('schedule.expression')}
                hint={t('schedule.expressionHint')}
                name="cron"
                required
                defaultValue={cron?.cron ?? ''}
              />
              <Field
                label={t('schedule.timezone')}
                name="tz"
                required
                defaultValue={cron?.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone}
              />
              <Field
                label={t('schedule.until')}
                name="until"
                type="datetime-local"
                defaultValue={cron?.until ? toLocalInput(cron.until) : ''}
              />
              <Select
                label={t('schedule.overlap')}
                name="overlap"
                defaultValue={cron?.overlap ?? DEFAULT_SCHEDULE_OVERLAP}
              >
                <option value="skip">{t('schedule.overlapSkip')}</option>
                <option value="queue">{t('schedule.overlapQueue')}</option>
                <option value="allow">{t('schedule.overlapAllow')}</option>
              </Select>
              <Field
                label={t('schedule.maxOpen')}
                hint={t('schedule.maxOpenHint')}
                name="max_open_children"
                type="number"
                min={1}
                max={20}
                defaultValue={cron?.max_open_children ?? DEFAULT_MAX_OPEN_CHILDREN}
              />
            </>
          )}
          <Button type="submit" variant="secondary" className="self-start">
            {t('schedule.save')}
          </Button>
        </form>
      )}
      {schedule && <Stored schedule={schedule} />}
    </div>
  );
}

/** What the saved schedule will do. */
function Stored({ schedule }: { schedule: Schedule }) {
  const { t } = useTranslation('card');
  const preview = useQuery(storedPreviewQuery(schedule));
  return (
    <div
      role="group"
      aria-label={t('schedule.stored')}
      className="flex flex-col gap-2 border-t border-border pt-3"
    >
      <p className="text-sm">{t('cron' in schedule ? 'schedule.template' : 'schedule.waits')}</p>
      {preview.data && <Preview preview={preview.data} />}
    </div>
  );
}
