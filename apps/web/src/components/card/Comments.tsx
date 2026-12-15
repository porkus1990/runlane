import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useAddComment } from '../../board/api.ts';
import type { CardDetail } from '../../board/types.ts';
import { errorText } from '../../lib/api.ts';
import { cardRunsQuery, useRunAction } from '../../runs/api.ts';
import { Button } from '../Button.tsx';
import { MarkdownView } from '../MarkdownEditor.tsx';
import { actorName, formatTime } from './actor.ts';

export function Comments({ detail }: { detail: CardDetail }) {
  const { t } = useTranslation('card');
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-2">
        {detail.comments.map((comment) => (
          <li
            key={comment.id}
            className={`rounded-control border p-3 ${
              comment.kind === 'question' ? 'border-warning' : 'border-border'
            }`}
          >
            <p className="text-xs text-muted">
              {actorName(t, comment.author)} · {formatTime(comment.created_at)}
              {comment.kind !== 'comment' && ` · ${t(`comment.kind.${comment.kind}`)}`}
            </p>
            <MarkdownView text={comment.body} />
          </li>
        ))}
      </ul>
    </div>
  );
}

export function useQuestion(detail: CardDetail) {
  const waiting = useQuery(cardRunsQuery(detail.card.ref)).data?.runs.find(
    (run) => run.status === 'needs_input',
  );

  const open = detail.comments.findLast((c) => c.kind === 'question' || c.kind === 'answer');
  return { waiting, question: open?.kind === 'question' ? open : undefined };
}

export function CommentForm({
  detail,
  commentOnly = false,
}: {
  detail: CardDetail;
  commentOnly?: boolean;
}) {
  const { t } = useTranslation('card');
  const add = useAddComment(detail.card.ref);
  const action = useRunAction();
  const { waiting, question } = useQuestion(detail);
  const answering = !commentOnly && (!!waiting || !!question);
  const [body, setBody] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!body.trim()) return;
    const done = { onSuccess: () => setBody('') };
    // The run stores the answer on the card itself.
    if (!commentOnly && waiting)
      action.mutate({ type: 'input', id: waiting.id, text: body.trim() }, done);
    else add.mutate({ body, kind: answering ? 'answer' : 'comment' }, done);
  };

  return (
    <form
      onSubmit={submit}
      className="flex shrink-0 flex-wrap items-end gap-2 border-t border-border bg-surface p-3 sm:px-6"
    >
      <textarea
        aria-label={answering ? t('comment.answer') : t('comment.new')}
        placeholder={answering ? t('comment.answer') : t('comment.new')}
        id="card-message"
        rows={1}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        className="field-sizing-content min-h-11 max-h-[24dvh] flex-1 min-w-0 rounded-control border border-border bg-bg p-3"
      />
      {(add.error ?? action.error) && (
        <p role="alert" className="order-last w-full text-danger">
          {errorText(t, add.error ?? action.error)}
        </p>
      )}
      <Button
        type="submit"
        className="brand"
        disabled={add.isPending || action.isPending || !body.trim()}
      >
        {t('comment.send')}
      </Button>
    </form>
  );
}
