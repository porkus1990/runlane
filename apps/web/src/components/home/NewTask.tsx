import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNotice } from '../../app/notice.ts';
import { boardQuery, useCreateCard } from '../../board/api.ts';
import type { ProjectSummary } from '../../board/types.ts';
import { errorText } from '../../lib/api.ts';
import { isPractice } from '../../lib/practice.ts';
import { Dialog } from '../Dialog.tsx';

export function NewTask({
  projects,
  close,
  initial,
}: {
  projects: ProjectSummary[];
  initial?: string | undefined;
  close: () => void;
}) {
  const { t } = useTranslation('home');
  const navigate = useNavigate();
  const notify = useNotice();
  const [slug, setSlug] = useState(
    projects.find((p) => p.slug === initial)?.slug ?? projects[0]?.slug ?? '',
  );
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const board = useQuery(boardQuery(slug));
  const create = useCreateCard(slug);
  const target =
    board.data?.columns.find((c) => c.role === 'backlog' && c.trigger?.on_enter !== 'start_run') ??
    board.data?.columns.find((c) => c.trigger?.on_enter !== 'start_run' && c.role !== 'done');
  const error = board.error ?? create.error;
  return (
    <Dialog workspace title={t('desk.task').replace(/^\+\s*/, '')} onClose={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!target || !title.trim() || create.isPending) return;
          create.mutate(
            { title: title.trim(), kind: 'code', body: body.trim(), column_id: target.id },
            {
              onSuccess: () => {
                notify(t('workspace:draftSaved'));
                close();
                void navigate(
                  isPractice
                    ? { to: '/board', search: { project: slug } }
                    : { to: '/projects/' + slug },
                );
              },
            },
          );
        }}
      >
        <label>
          {t('card:title')}
          <input
            data-autofocus
            value={title}
            required
            pattern={'.*\\S.*'}
            maxLength={90}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t('workspace:titleHint')}
          />
        </label>
        <label>
          {t('desk.project')}
          <select
            aria-label={t('desk.project')}
            disabled={create.isPending}
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.slug}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('card:body')}
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={t('workspace:descriptionHint')}
          />
        </label>
        {error && (
          <p role="alert" className="text-danger">
            {errorText(t, error)}
          </p>
        )}
        {board.data && !target && <p role="alert">{t('desk.noTarget')}</p>}
        <button className="btn primary" type="submit" disabled={!target || create.isPending}>
          {t('workspace:draftSubmit')}
        </button>
      </form>
    </Dialog>
  );
}
