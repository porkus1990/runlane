import { useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { isPractice } from '../../lib/practice.ts';
import { Dialog } from '../Dialog.tsx';
import { Glyph } from '../Glyph.tsx';

export function SettingsShortcuts({ owner, onClose }: { owner: boolean; onClose: () => void }) {
  const { t } = useTranslation('settings-shortcuts');
  const navigate = useNavigate();

  const open = (to: '/integrations' | '/agents' | '/settings') => {
    onClose();
    void navigate({ to });
  };

  return (
    <Dialog title={t('settings:nav')} onClose={onClose} workspace>
      <p>{t(isPractice ? 'demo:practice.local' : owner ? 'workspaceIntro' : 'accountIntro')}</p>
      {(owner || isPractice) && (
        <>
          <button type="button" className="btn" onClick={() => open('/integrations')}>
            <Glyph name="Blocks" size={16} />
            {t('workspace:integrations')}
          </button>
          <button type="button" className="btn" onClick={() => open('/agents')}>
            <Glyph name="Cpu" size={16} />
            {t(isPractice ? 'demo:practice.limits' : 'agentsAndLimits')}
          </button>
        </>
      )}
      {isPractice ? (
        <button type="button" className="btn" onClick={() => location.assign('/practice/')}>
          <Glyph name="RotateCcw" size={16} />
          {t('workspace:resetDemo')}
        </button>
      ) : (
        <button type="button" className="btn" onClick={() => open('/settings')}>
          <Glyph name="Settings" size={16} />
          {t('allSettings')}
        </button>
      )}
    </Dialog>
  );
}
