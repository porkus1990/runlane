import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { boardQuery, useCreateCard } from '../../board/api.ts';
import type { ProjectSummary } from '../../board/types.ts';
import { errorText } from '../../lib/api.ts';
import { Dialog } from '../Dialog.tsx';
import { Button } from '../Button.tsx';
import { Field } from '../Field.tsx';
import { Select } from '../Select.tsx';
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
  const [slug, setSlug] = useState(initial ?? projects[0]?.slug ?? '');
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<'code' | 'action' | 'research'>('code');
  const board = useQuery(boardQuery(slug));
  const create = useCreateCard(slug);
  const target =
    board.data?.columns.find((c) => c.role === 'backlog' && c.trigger?.on_enter !== 'start_run') ??
    board.data?.columns.find((c) => c.trigger?.on_enter !== 'start_run' && c.role !== 'done');
  const error = board.error ?? create.error;
  return (
    <Dialog title={t('desk.task')} onClose={close}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!target || !title.trim() || create.isPending) return;
          create.mutate(
            { title: title.trim(), kind, column_id: target.id },
            {
              onSuccess: ({ card }) => {
                close();
                void navigate({ to: '/projects/' + slug + '/' + card.ref });
              },
            },
          );
        }}
      >
        <Select
          disabled={create.isPending}
          label={t('desk.project')}
          value={slug}
          onChange={(e) => setSlug(e.target.value)}
        >
          {projects.map((p) => (
            <option key={p.id} value={p.slug}>
              {p.name}
            </option>
          ))}
        </Select>
        <Field
          label={t('card:title')}
          data-autofocus
          maxLength={300}
          required
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <div className="grid gap-2 sm:grid-cols-3">
          {(['code', 'research', 'action'] as const).map((k) => (
            <button
              type="button"
              className="rounded-control border border-border p-2 text-left text-sm aria-pressed:border-accent aria-pressed:bg-accent/5"
              aria-pressed={kind === k}
              key={k}
              onClick={() => setKind(k)}
            >
              {t('board:kind.' + k)}
              <small className="block text-muted">{t('card:example.' + k)}</small>
            </button>
          ))}
        </div>
        {error && (
          <p role="alert" className="text-danger">
            {errorText(t, error)}
          </p>
        )}
        {board.data && !target && <p role="alert">{t('desk.noTarget')}</p>}
        <Button type="submit" disabled={!target || create.isPending || !title.trim()}>
          {t('desk.add', { name: target?.name ?? '…' })}
        </Button>
      </form>
    </Dialog>
  );
}
