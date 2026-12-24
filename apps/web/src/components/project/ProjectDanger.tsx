/** Putting a project away, and erasing it for good after its key was typed. */
import type { Project } from '@runlane/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { ConfirmationDialog, useConfirm } from '../Confirmation.tsx';
import { Field } from '../Field.tsx';

export function ProjectDanger({ project }: { project: Project }) {
  const { t } = useTranslation('project');
  const client = useQueryClient();
  const navigate = useNavigate();
  const ask = useConfirm();
  const [deleting, setDeleting] = useState(false);
  const [typed, setTyped] = useState('');
  const refresh = () => client.invalidateQueries({ queryKey: ['projects'] });
  const archive = useMutation({
    mutationFn: (archived: boolean) =>
      api(`/projects/${project.id}`, { method: 'PATCH', body: { archived } }),
    onSuccess: async (_, archived) => {
      if (archived) await navigate({ to: '/' });
      await Promise.all([refresh(), client.invalidateQueries({ queryKey: ['board'] })]);
    },
  });
  const remove = useMutation({
    mutationFn: () =>
      api(`/projects/${project.id}`, { method: 'DELETE', body: { confirm: typed } }),
    onSuccess: async () => {
      await navigate({ to: '/' });
      client.removeQueries({ queryKey: ['board', project.slug] });
      await refresh();
    },
  });
  return (
    <section
      aria-label={t('danger.title')}
      className="flex flex-col items-start gap-3 rounded-panel border border-danger p-3"
    >
      <h3 className="font-semibold">{t('danger.title')}</h3>
      <p className="text-sm text-muted">{t('danger.archiveHint')}</p>
      <Button
        variant="secondary"
        disabled={archive.isPending}
        onClick={async () => {
          if (project.archived) archive.mutate(false);
          else if (await ask(t('danger.confirmArchive', { name: project.name })))
            archive.mutate(true);
        }}
      >
        {t(project.archived ? 'danger.restore' : 'danger.archive')}
      </Button>
      {archive.error && (
        <p role="alert" className="text-danger">
          {errorText(t, archive.error)}
        </p>
      )}
      <Button
        variant="ghost"
        className="text-danger"
        onClick={() => {
          setTyped('');
          remove.reset();
          setDeleting(true);
        }}
      >
        {t('danger.delete')}
      </Button>
      {deleting &&
        // Outside the settings dialog: its styles must not reach into the question.
        createPortal(
          <ConfirmationDialog
            destructive
            title={t('danger.deleteTitle', { name: project.name })}
            message={t('danger.deleteMessage')}
            confirmLabel={t('danger.deleteConfirm')}
            busy={remove.isPending}
            confirmDisabled={typed !== project.slug}
            onConfirm={() => remove.mutate()}
            onCancel={() => setDeleting(false)}
          >
            <Field
              label={t('danger.key', { key: project.slug })}
              autoComplete="off"
              autoCapitalize="none"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
            {remove.error && (
              <p role="alert" className="text-danger">
                {errorText(t, remove.error)}
              </p>
            )}
          </ConfirmationDialog>,
          document.querySelector('.rl') ?? document.body,
        )}
    </section>
  );
}
