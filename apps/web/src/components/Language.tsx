import { useTranslation } from 'react-i18next';
import { activeLanguage, englishReady, loadLanguage } from '../i18n/index.ts';
import { normalizeLanguage, storeLanguage } from '../i18n/locale.ts';

export function Language() {
  const { t, i18n } = useTranslation();
  if (!englishReady) return null;

  return (
    <select
      className="min-h-11 rounded-control border border-border bg-surface px-2 text-sm"
      aria-label={t('language')}
      value={activeLanguage()}
      onChange={(event) => {
        const language = normalizeLanguage(event.currentTarget.value);
        if (!language) return;
        // Switch only once the texts are there; offline the current language stays.
        void loadLanguage(language).then(
          () => {
            storeLanguage(language);
            return i18n.changeLanguage(language);
          },
          () => {},
        );
      }}
    >
      <option value="de" lang="de">
        Deutsch
      </option>
      <option value="en" lang="en">
        English
      </option>
    </select>
  );
}
