import { useMutation } from '@tanstack/react-query';
import type { Schedule } from '@werkbank/shared';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Field } from '../Field.tsx';
import { previewSchedule } from './api.ts';
import { Preview } from './Preview.tsx';

/** A sentence becomes a schedule that is shown first and saved only after confirmation. */
export function FromText({ onSave }: { onSave: (next: Schedule) => void }) {
  const { t } = useTranslation('card');
  const [text, setText] = useState('');
  const preview = useMutation({
    mutationFn: (value: string) =>
      previewSchedule({ text: value, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (text.trim()) preview.mutate(text.trim());
  };

  return (
    <div className="flex flex-col gap-3">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field
          label={t('schedule.sentence')}
          hint={t('schedule.sentenceHint')}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            preview.reset();
          }}
        />
        <Button type="submit" variant="secondary" className="self-start">
          {t('schedule.understand')}
        </Button>
      </form>
      {preview.error && (
        <p role="alert" className="text-danger">
          {errorText(t, preview.error)}
        </p>
      )}
      {preview.data && (
        <div
          role="group"
          aria-label={t('schedule.confirmation')}
          className="flex flex-col gap-2 rounded-control bg-surface-2 p-3"
        >
          <Preview preview={preview.data} />
          <Button className="self-start" onClick={() => onSave(preview.data.schedule)}>
            {t('schedule.accept')}
          </Button>
        </div>
      )}
    </div>
  );
}
