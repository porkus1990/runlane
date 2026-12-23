import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { ProjectSummary } from '../../board/types.ts';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { ConfirmationDialog } from '../Confirmation.tsx';
import { Select } from '../Select.tsx';

const ROLES = ['viewer', 'developer', 'reviewer', 'lead'] as const;
interface Result {
  dry_run: boolean;
  assigned: number;
  skipped: number;
  remaining: number;
}

/**
 * Owner notice after the upgrade from Alpha 1 (HD-4): members without any project membership see
 * nothing. Offers to give all of them one role in one project (with a preview first).
 */
export function AccessBanner({
  count,
  projects,
  onDone,
}: {
  count: number;
  projects: ProjectSummary[] | undefined;
  onDone: () => void | Promise<unknown>;
}) {
  const { t } = useTranslation('settings');
  const [open, setOpen] = useState(false);
  const [project, setProject] = useState('');
  const [role, setRole] = useState<(typeof ROLES)[number]>('viewer');
  const [preview, setPreview] = useState<Result | null>(null);
  const run = useMutation({
    mutationFn: (dry_run: boolean) =>
      api<Result>('/team/migrate-access', {
        method: 'POST',
        body: { project_id: project, role, dry_run },
      }),
    gcTime: 0,
  });
  const close = () => {
    setOpen(false);
    setPreview(null);
    run.reset();
  };
  const choose = (apply: () => void) => {
    apply();
    setPreview(null);
    run.reset();
  };
  const confirm = () => {
    if (!preview) {
      run.mutate(true, { onSuccess: setPreview });
      return;
    }
    run.mutate(false, {
      onSuccess: async () => {
        await onDone();
        close();
      },
    });
  };
  const selectable = projects?.filter((p) => !p.archived) ?? [];
  return (
    <section
      className="grid gap-2 rounded-control border border-warning p-3"
      aria-labelledby="access-banner-title"
    >
      <h3 id="access-banner-title" className="font-medium">
        {t('team.orphans.title', { count })}
      </h3>
      <p className="text-sm">{t('team.orphans.body')}</p>
      <div>
        <Button variant="secondary" onClick={() => setOpen(true)}>
          {t('team.orphans.open')}
        </Button>
      </div>
      {open && (
        <ConfirmationDialog
          title={t('team.orphans.dialogTitle')}
          message={t('team.orphans.dialogBody', { count })}
          confirmLabel={preview ? t('team.orphans.apply') : t('team.orphans.preview')}
          confirmDisabled={!project}
          busy={run.isPending}
          onConfirm={confirm}
          onCancel={close}
        >
          <div className="grid gap-3">
            <Select
              label={t('team.orphans.project')}
              value={project}
              onChange={(event) => choose(() => setProject(event.target.value))}
            >
              <option value="">{t('team.orphans.choose')}</option>
              {selectable.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
            <Select
              label={t('team.orphans.role')}
              value={role}
              onChange={(event) =>
                choose(() => setRole(event.target.value as (typeof ROLES)[number]))
              }
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {t('team.' + r)}
                </option>
              ))}
            </Select>
            {preview && (
              <p role="status">
                {t('team.orphans.previewResult', {
                  assigned: preview.assigned,
                  skipped: preview.skipped,
                })}
              </p>
            )}
            {run.error && (
              <p className="text-danger" role="alert">
                {errorText(t, run.error)}
              </p>
            )}
          </div>
        </ConfirmationDialog>
      )}
    </section>
  );
}
