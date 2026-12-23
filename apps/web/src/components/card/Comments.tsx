import { useQuestion } from './useQuestion.ts';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useAddComment } from '../../board/api.ts';
import type { CardDetail } from '../../board/types.ts';
import { errorText } from '../../lib/api.ts';
import { useRunAction } from '../../runs/api.ts';
import { Glyph, initials } from '../Glyph.tsx';
import { useQuery } from '@tanstack/react-query';
import { meQuery } from '../../lib/auth.ts';
import { MarkdownView } from '../MarkdownEditor.tsx';
import { actorName, formatTime } from './actor.ts';

export function Comments({ detail }: { detail: CardDetail }) {
  const { t } = useTranslation('card');
  const me = useQuery(meQuery).data;
  return (
    <ul>
      {detail.comments.map((comment) => {
        const name =
          me && comment.author === 'user:' + me.id ? me.name : actorName(t, comment.author);
        return (
          <li key={comment.id} className="tk-comment">
            <span className="tk-avatar">{initials(name)}</span>
            <div className="min-w-0">
              <p>
                <b>{name}</b> {formatTime(comment.created_at)}{' '}
                {comment.kind !== 'comment' && ' · ' + t('comment.kind.' + comment.kind)}
              </p>
              <MarkdownView text={comment.body} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
export function CommentForm({
  detail,
  commentOnly = false,
  drafts,
}: {
  detail: CardDetail;
  commentOnly?: boolean;
  drafts?: Map<string, string>;
}) {
  const { t } = useTranslation('card');
  const add = useAddComment(detail.card.ref);
  const action = useRunAction();
  const { waiting } = useQuestion(detail);
  // Only a waiting run takes an answer; everything else is a plain comment.
  const answering = !commentOnly && !!waiting;
  const key = detail.card.id;
  const [body, setBody] = useState(() => drafts?.get(key) ?? '');
  const change = (value: string) => {
    if (value) drafts?.set(key, value);
    else drafts?.delete(key);
    setBody(value);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!body.trim() || add.isPending || action.isPending) return;
    const done = { onSuccess: () => change('') };
    // The run stores the answer on the card itself.
    if (!commentOnly && waiting)
      action.mutate({ type: 'input', id: waiting.id, text: body.trim() }, done);
    else add.mutate({ body, kind: 'comment' }, done);
  };

  return (
    <form onSubmit={submit} className="tk-compose">
      <textarea
        aria-label={answering ? t('comment.answer') : t('comment.new')}
        placeholder={answering ? t('comment.answer') : t('comment.new')}
        id="card-message"
        rows={1}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.form?.requestSubmit();
          }
        }}
        value={body}
        disabled={add.isPending || action.isPending}
        onChange={(e) => change(e.target.value)}
        className="field-sizing-content max-h-[24dvh] flex-1 min-w-0"
      />
      {(add.error ?? action.error) && (
        <p role="alert" className="order-last w-full text-danger">
          {errorText(t, add.error ?? action.error)}
        </p>
      )}
      <button
        type="submit"
        className="btn primary"
        aria-label={t('comment.send')}
        title={t('comment.send')}
        disabled={add.isPending || action.isPending || !body.trim()}
      >
        <Glyph name="Send" size={16} />
      </button>
    </form>
  );
}
