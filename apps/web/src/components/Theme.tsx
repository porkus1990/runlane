import { useState } from 'react';
import { useTranslation } from 'react-i18next';

const CHOICES = ['system', 'light', 'dark'] as const;

/** Colour theme of this browser; public/theme.js applies and stores the choice. */
export function Theme() {
  const { t } = useTranslation();
  const [choice, setChoice] = useState(
    () => globalThis.document?.documentElement.dataset.themeChoice ?? 'system',
  );
  return (
    <select
      className="min-h-11 rounded-control border border-border bg-surface px-2 text-sm"
      aria-label={t('theme.label')}
      value={choice}
      onChange={(event) => {
        setChoice(event.currentTarget.value);
        window.dispatchEvent(
          new CustomEvent('runlane:theme', { detail: event.currentTarget.value }),
        );
      }}
    >
      {CHOICES.map((value) => (
        <option key={value} value={value}>
          {t(`theme.${value}`)}
        </option>
      ))}
    </select>
  );
}
