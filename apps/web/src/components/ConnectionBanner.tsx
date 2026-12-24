import { useMutationState } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useConnectionBanner } from '../lib/connection-status.ts';

const TEXTS = {
  offline: 'connection.offline',
  lost: 'connection.lost',
  denied: 'connection.denied',
} as const;

/**
 * Visible only without a network, while a live connection is lost or its access was revoked.
 * `offlineOnly` is for panels that cover the page and with it the banner of the layout.
 */
export function ConnectionBanner({ offlineOnly = false }: { offlineOnly?: boolean }) {
  const { t } = useTranslation();
  const banner = useConnectionBanner();
  const waiting = useMutationState({
    filters: { status: 'pending', predicate: (mutation) => mutation.state.isPaused },
  }).length;
  const shown = offlineOnly && banner !== 'offline' ? 'none' : banner;
  return (
    <div role="status" aria-live="polite">
      {shown !== 'none' && (
        <p className="border-b border-border bg-surface-2 px-4 py-2 text-center text-sm">
          {t(TEXTS[shown])}
          {shown === 'offline' && waiting > 0 && ' ' + t('connection.waiting', { count: waiting })}
        </p>
      )}
    </div>
  );
}
