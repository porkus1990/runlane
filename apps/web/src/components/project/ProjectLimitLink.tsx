/** From a waiting card straight to the setting that holds it back. Owner only. */
import type { Project } from '@runlane/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../Button.tsx';
import { Dialog } from '../Dialog.tsx';
import { ProjectParallel } from './ProjectParallel.tsx';

export function ProjectLimitLink({ project, waiting }: { project: Project; waiting: boolean }) {
  const { t } = useTranslation('project');
  const [open, setOpen] = useState(false);
  return (
    <>
      {waiting && (
        <Button variant="ghost" className="self-start" onClick={() => setOpen(true)}>
          {t('parallel.change')}
        </Button>
      )}
      {open && (
        <Dialog title={t('title')} onClose={() => setOpen(false)}>
          <ProjectParallel project={project} />
        </Dialog>
      )}
    </>
  );
}
