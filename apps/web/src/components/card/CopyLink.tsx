/** Copies the address of the card that is shown. */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Glyph } from '../Glyph.tsx';

export function CopyLink() {
  const { t } = useTranslation('card');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 1800);
    return () => clearTimeout(timer);
  }, [notice]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      setNotice(t('drawer.copied'));
    } catch {
      setNotice(t('drawer.failed'));
    }
  };
  return (
    <>
      <button
        type="button"
        className="tk-icon tk-copy"
        title={t('drawer.copy')}
        aria-label={t('drawer.copy')}
        onClick={copy}
      >
        <Glyph name="Link2" />
      </button>
      {notice && (
        <div role="status" className="tk-notice">
          {notice}
        </div>
      )}
    </>
  );
}
