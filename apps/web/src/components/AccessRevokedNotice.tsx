import { useNavigate } from '@tanstack/react-router';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { dismissAccessRevoked, useAccessRevoked } from '../lib/access-revoked.ts';

/** Announces a withdrawn project access and moves the user to the overview. */
export function AccessRevokedNotice() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const revoked = useAccessRevoked();
  useEffect(() => {
    if (revoked) void navigate({ to: '/' });
  }, [revoked, navigate]);
  if (!revoked) return null;
  return (
    <p
      role="alert"
      className="flex items-center justify-center gap-3 border-b border-border bg-surface-2 px-4 py-2 text-center text-sm text-danger"
    >
      {t('access.revoked')}
      <button className="min-h-11 px-2 underline" onClick={dismissAccessRevoked}>
        {t('close')}
      </button>
    </p>
  );
}
