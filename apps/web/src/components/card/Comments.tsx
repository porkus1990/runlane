import { useQuestion } from './useQuestion.ts';
import { useEffect, useState, type FormEvent } from 'react';
import type { QuestionChoices } from '@runlane/shared';
import { useNotice } from '../../app/notice.ts';
import { isPractice } from '../../lib/practice.ts';
import { useStoredText } from '../../lib/stored-text.ts';
import { useTranslation } from 'react-i18next';
import { useAddComment } from '../../board/api.ts';
import { forgetAttempt } from '../../board/send-comment.ts';
import { onDraftReset, resetDraft } from '../../lib/draft-store.ts';
import type { CardDetail } from '../../board/types.ts';
import { errorText } from '../../lib/api.ts';
import { useRunAction } from '../../runs/api.ts';
import { Glyph, initials } from '../Glyph.tsx';
import { useMutationState, useQuery } from '@tanstack/react-query';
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
}: {
  detail: CardDetail;
  commentOnly?: boolean;
}) {
  const { t } = useTranslation('card');
  const add = useAddComment(detail.card.ref);
  const action = useRunAction();
  const { waiting, question } = useQuestion(detail);
  // Only a waiting run takes an answer; everything else is a plain comment.
  const answering = !commentOnly && !!waiting;
  const draftKey = detail.card.id + ':comment';
  const [body, change] = useStoredText(draftKey);
  // A panel that was closed and opened again learns here that its text arrived.
  useEffect(() => onDraftReset(draftKey, change));
  // Also what such an earlier panel sent is still on its way; `true` means: waits for the network.
  const unsent = useMutationState({
    filters: {
      status: 'pending',
      predicate: (mutation) => {
        const key = mutation.options.mutationKey;
        if (key) return key[0] === 'comment' && key[1] === detail.card.ref;
        const sent = mutation.state.variables as { type?: string; id?: string } | undefined;
        return sent?.type === 'input' && sent.id === waiting?.id;
      },
    },
    select: (mutation) => mutation.state.isPaused,
  });
  const busy = add.isPending || action.isPending || unsent.length > 0;
  const optionEvent =
    question &&
    detail.events.findLast(
      (e) => e.type === 'question_options' && e.payload.question_id === question.id,
    );
  const choices = optionEvent?.payload.choices as QuestionChoices | undefined;
  const [picked, setPicked] = useState<{ questionId: string; optionId: string }>();
  const chosen = choices?.options.find(
    (o) => o.id === picked?.optionId && question?.id === picked?.questionId,
  );
  const insert = (context: string) => change([body.trim(), context].filter(Boolean).join('\n\n'));
  const notify = useNotice();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!body.trim() || busy) return;
    // The run stores the answer on the card itself.
    const sent =
      !commentOnly && waiting
        ? action.mutateAsync({
            type: 'input',
            id: waiting.id,
            text: body.trim(),
            ...(question && { question_id: question.id }),
            ...(chosen && { option_id: chosen.id }),
          })
        : add.mutateAsync({ body, kind: 'comment' });
    // Clear only what arrived, also if the panel was closed meanwhile.
    const answered = !commentOnly && !!waiting;
    sent.then(
      () => {
        resetDraft(draftKey, '');
        if (answered) notify(t(isPractice ? 'demo:practice.replied' : 'workspace:answerSaved'));
      },
      () => undefined,
    );
  };

  return (
    <form onSubmit={submit} className="tk-compose">
      {!commentOnly && waiting && (
        <div className="options order-first w-full">
          {choices && question ? (
            choices.options.map((o, index) => (
              <button
                key={o.id}
                className="btn"
                type="button"
                aria-pressed={chosen?.id === o.id}
                onClick={() => {
                  setPicked({ questionId: question.id, optionId: o.id });
                  change(o.answer);
                }}
              >
                <Glyph name={index === 0 ? 'Check' : 'Minus'} size={16} />
                {o.label}
                {choices.recommended_option_id === o.id
                  ? ' · ' + t('workspace:recommendedChoice')
                  : ''}
              </button>
            ))
          ) : (
            <>
              <button
                className="btn"
                type="button"
                onClick={() =>
                  insert(
                    [detail.card.ref + ' · ' + detail.card.title, detail.card.body.trim()]
                      .filter(Boolean)
                      .join('\n'),
                  )
                }
              >
                <Glyph name="FileText" size={16} />
                {t('workspace:insertTaskContext')}
              </button>
              {!!detail.card.acceptance?.trim() && (
                <button
                  className="btn"
                  type="button"
                  onClick={() => insert(detail.card.acceptance)}
                >
                  <Glyph name="Check" size={16} />
                  {t('workspace:insertAcceptance')}
                </button>
              )}
            </>
          )}
          {choices?.rationale && <p className="w-full text-sm">{choices.rationale}</p>}
          {chosen?.consequence && <p className="w-full text-sm">{chosen.consequence}</p>}
        </div>
      )}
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
        data-persisted
        disabled={busy}
        onChange={(e) => {
          forgetAttempt(detail.card.ref);
          change(e.target.value);
        }}
        className="field-sizing-content max-h-[24dvh] flex-1 min-w-0"
      />
      {unsent.some(Boolean) && (
        <p role="status" className="order-last w-full text-sm text-muted">
          {t('comment.waiting')}
        </p>
      )}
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
        disabled={busy || !body.trim()}
      >
        <Glyph name="Send" size={16} />
      </button>
    </form>
  );
}
