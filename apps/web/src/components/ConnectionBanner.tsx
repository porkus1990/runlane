import { useTranslation } from 'react-i18next';
import { useConnectionBanner } from '../lib/connection-status.ts';

/** Visible only while a live connection is lost or its access was revoked. */
export function ConnectionBanner() {
  const { t } = useTranslation();
  const banner = useConnectionBanner();
  return (
    <div role="status" aria-live="polite">
      {banner !== 'none' && (
        <p className="border-b border-border bg-surface-2 px-4 py-2 text-center text-sm">
          {t(banner === 'denied' ? 'connection.denied' : 'connection.lost')}
        </p>
      )}
    </div>
  );
}
