/** Project setting for issue mirroring (PLAN 10.3): a button on the board and its dialog. */
import type { Project, ProjectDefaults } from '@runlane/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Dialog } from '../Dialog.tsx';
import { Select } from '../Select.tsx';

const MODES = ['off', 'import', 'two_way'] as const;
type Mode = NonNullable<ProjectDefaults['issue_sync']>;

function IssueSyncDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const { t } = useTranslation('issues');
  const client = useQueryClient();
  const mode = project.defaults.issue_sync ?? 'off';
  const refresh = () => client.invalidateQueries({ queryKey: ['board'] });
  const save = useMutation({
    mutationFn: (issue_sync: Mode) =>
      api(`/projects/${project.id}`, {
        method: 'PATCH',
        body: { defaults: { ...project.defaults, issue_sync } },
      }),
    onSuccess: refresh,
  });
  const sync = useMutation({
    mutationFn: () =>
      api<{
        imported: number;
        errors: string[];
        truncated: { repo: string; count: number }[];
        paused_until: string | null;
      }>(`/projects/${project.id}/issues/sync`, {
        method: 'POST',
      }),
    onSuccess: refresh,
  });
  const error = save.error ?? sync.error;

  return (
    <Dialog title={t('title')} onClose={onClose}>
      <Select
        label={t('mode')}
        value={mode}
        disabled={save.isPending}
        onChange={(e) => save.mutate(e.target.value as Mode)}
      >
        {MODES.map((value) => (
          <option key={value} value={value}>
            {t(`modes.${value}`)}
          </option>
        ))}
      </Select>
      <p className="text-sm text-muted">{t(`hints.${mode}`)}</p>
      {mode !== 'off' && (
        <>
          <p className="text-sm text-muted">{t('untrusted')}</p>
          <Button variant="secondary" disabled={sync.isPending} onClick={() => sync.mutate()}>
            {sync.isPending ? t('syncing') : t('sync')}
          </Button>
        </>
      )}
      {sync.data && (
        <div role="status" className="text-sm">
          <p>{t('imported', { count: sync.data.imported })}</p>
          {sync.data.truncated.map(({ repo, count }) => (
            <p key={repo}>{t('truncated', { repo, count })}</p>
          ))}
          {sync.data.paused_until && (
            <p>{t('paused', { time: new Date(sync.data.paused_until).toLocaleTimeString() })}</p>
          )}
          {sync.data.errors.map((message) => (
            <p key={message} className="text-danger">
              {message}
            </p>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {errorText(t, error)}
        </p>
      )}
    </Dialog>
  );
}

export function IssueSync({ project }: { project: Project }) {
  const { t } = useTranslation('issues');
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="ghost" className="shrink-0" onClick={() => setOpen(true)}>
        {t('button')}
      </Button>
      {open && <IssueSyncDialog project={project} onClose={() => setOpen(false)} />}
    </>
  );
}
