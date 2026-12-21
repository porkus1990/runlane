import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

/** Reviewer-provided images stay in this dialog. No remote URLs or HTML from a checkout. */
function Screenshot({ side }: { side: 'before' | 'after' }) {
  const { t } = useTranslation('workspace');
  const [src, setSrc] = useState<string>();
  const [error, setError] = useState(false);
  useEffect(
    () => () => {
      if (src) URL.revokeObjectURL(src);
    },
    [src],
  );
  return (
    <div className="min-w-0">
      <label className="grid gap-2 text-sm font-medium">
        {t(side)}
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="w-full cursor-pointer truncate text-xs file:mr-2 file:min-h-10 file:rounded-control file:border file:border-border file:bg-surface file:px-2"
          onChange={(event) => {
            const file = event.target.files?.[0];
            const valid =
              file &&
              ['image/png', 'image/jpeg', 'image/webp'].includes(file.type) &&
              file.size <= 10 * 1024 * 1024;
            setError(!!file && !valid);
            setSrc(valid ? URL.createObjectURL(file) : undefined);
          }}
        />
      </label>
      {src && !error && (
        <img
          alt={t(side)}
          className="mt-2 h-auto w-full rounded-control border border-border"
          src={src}
          onError={() => setError(true)}
        />
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {t('invalidImage')}
        </p>
      )}
    </div>
  );
}
export function ScreenshotCompare() {
  const { t } = useTranslation('workspace');
  return (
    <details className="my-4 rounded-control border border-border bg-bg p-3">
      <summary className="cursor-pointer text-sm font-medium">{t('compare')}</summary>
      <p className="my-3 text-xs text-muted">{t('localOnly')}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Screenshot side="before" />
        <Screenshot side="after" />
      </div>
    </details>
  );
}
