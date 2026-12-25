/** Runlane's own texts (comments, log lines, results) in the language of the reader. */
import {
  parseSystemText,
  systemSegments,
  type Segment,
  type SystemText,
  type Translators,
} from '@runlane/shared';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '../i18n/format.ts';

export interface Translation {
  segments: Segment[];
  text: string;
  value: SystemText;
}

/**
 * Gives the translation of a stored code and its parameters. `null` means: show the stored words,
 * because they are German already (the reader's language) or carry no known code.
 */
export function useSystemText(): (stored: unknown) => Translation | null {
  const { t, i18n } = useTranslation(['runs', 'common']);
  const language = i18n.resolvedLanguage ?? i18n.language;
  const translate: Translators = {
    reason: (reason, fallback) => t(`runs:reason.${reason}`, { defaultValue: fallback }),
    error: (code, fallback) => {
      const [area = 'common', name = 'unknown'] = code.split('.');
      return t(`${area}:errors.${name}`, { defaultValue: fallback });
    },
    time: (value) =>
      Number.isNaN(Date.parse(value)) ? value : formatDateTime(value, { timeStyle: 'short' }),
  };
  return (stored) => {
    if (language !== 'en' || !stored || typeof stored !== 'object') return null;
    const { code, params } = stored as { code?: unknown; params?: unknown };
    const value = parseSystemText({ code, ...(params ? { params } : {}) });
    if (!value) return null;
    const segments = systemSegments('en', value, translate);
    return { segments, text: segments.map((s) => s.text).join(''), value };
  };
}

/** Plain text nodes only: parameters may come from agents, files or other systems. */
export function SystemSegments({ segments }: { segments: Segment[] }) {
  return segments.map((segment, i) =>
    segment.url ? (
      <a key={i} href={segment.text} target="_blank" rel="noreferrer" className="ops-link">
        {segment.text}
      </a>
    ) : (
      segment.text
    ),
  );
}

/** The words of a run result, translated where Runlane wrote them. */
export function useResultText() {
  const translate = useSystemText();
  return (result: { system_texts?: { message: string }[] } | null | undefined, words: string) =>
    translate(result?.system_texts?.find((entry) => entry.message === words))?.text ?? words;
}

/** The server names its own runner in German; that name is Runlane's text, not the owner's. */
export function useRunnerName() {
  const { t } = useTranslation('runs');
  return <T extends { kind: string; name: string }>(runner: T | undefined) =>
    runner?.kind === 'embedded' && runner.name === 'Eingebaut' ? t('embeddedRunner') : runner?.name;
}
