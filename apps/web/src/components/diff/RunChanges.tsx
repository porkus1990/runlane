/** The "Changes" toggle of a run; the view itself loads only when opened. */
import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { RunStatus } from '@runlane/shared';
import { readDraft } from '../../lib/draft-store.ts';
import { isPractice } from '../../lib/practice.ts';
import type { RunSummary } from '../../runs/api.ts';
import { Glyph } from '../Glyph.tsx';

const DiffView = lazy(() => import('./DiffView.tsx'));

export function RunChanges(props: {
  runId: string;
  status: RunStatus;
  canComment: boolean;
  onStarted?: (run: RunSummary) => void;
}) {
  const { t } = useTranslation('changes');
  // Comments that were not sent yet come back with the view.
  const [open, setOpen] = useState(() => readDraft('diff:' + props.runId) !== null);
  if (isPractice) return null;
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <button
        type="button"
        className="btn self-start"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Glyph name="FileCode2" size={16} />
        {t('title')}
        <Glyph name={open ? 'ChevronUp' : 'ChevronDown'} size={16} />
      </button>
      {open && (
        <Suspense fallback={<p role="status">{t('common:loading')}</p>}>
          <DiffView {...props} />
        </Suspense>
      )}
    </section>
  );
}
