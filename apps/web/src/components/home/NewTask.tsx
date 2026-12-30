import { policyExpired, policyQuery, useOrderAction } from '../../automation/api.ts';
import { requestId } from '../../lib/request-id.ts';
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
  const policy = useQuery(
    policyQuery(board.data?.project.id ?? '', board.data?.permissions.admin === true),
  );
  const order = useOrderAction();
  const ready =
    !policy.error &&
    policy.data?.can_manage &&
    !policy.data.policy.paused &&
    !policyExpired(policy.data.policy) &&
    ['auto', 'pr'].includes(policy.data.policy.mode);
  const submitting = create.isPending || order.isPending;
  const target =
    board.data?.columns.find((c) => c.role === 'backlog' && c.trigger?.on_enter !== 'start_run') ??
    board.data?.columns.find((c) => c.trigger?.on_enter !== 'start_run' && c.role !== 'done');
  const error = board.error ?? create.error;
  return (
    <Dialog workspace title={t('desk.task').replace(/^\+\s*/, '')} onClose={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!target || !title.trim() || submitting) return;
          const assign =
            ready &&
            (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'assign';
          create.mutate(
            { title: title.trim(), kind: 'code', body: body.trim(), column_id: target.id },
            {
              onSuccess: ({ card }) => {
                if (assign && policy.data) {
                  // The draft already exists even if the request to run it fails.
                  order.mutate(
                    {
                      id: card.id,
                      body: {
                        operation_id: requestId(),
                        action: 'start',
                        policy_version: policy.data.policy.version,
                        version: 0,
                        updated_at: card.updated_at,
                      },
                    },
                    {
                      onSettled: (_, error) => {
                        notify(error ? t('orders:draftOnly') : t('orders:assigned'));
                        close();
                        void navigate({ to: '/projects/' + slug + '/' + card.ref });
                      },
                    },
                  );
                  return;
                }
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
            disabled={submitting}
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
        {ready && policy.data && (
          <p className="text-sm text-muted">
            {t('orders:description.' + policy.data.policy.mode)} {t('orders:waitHint')}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            className={ready ? 'btn' : 'btn primary'}
            type="submit"
            value="idea"
            disabled={!target || submitting}
          >
            {ready ? t('orders:idea') : t('workspace:draftSubmit')}
          </button>
          {ready && (
            <button
              className="btn primary"
              type="submit"
              value="assign"
              disabled={!target || submitting}
            >
              {t('orders:action.start')}
            </button>
          )}
        </div>
      </form>
    </Dialog>
  );
}
