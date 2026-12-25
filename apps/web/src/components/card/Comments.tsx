import { useQuestion } from './useQuestion.ts';
import { useEffect, useState, type FormEvent } from 'react';
import { systemEntry, type QuestionChoices } from '@runlane/shared';
import { SystemSegments, useSystemText } from '../system-text.tsx';
import { useNotice } from '../../app/notice.ts';
import { isPractice } from '../../lib/practice.ts';
import { useStoredText } from '../../lib/stored-text.ts';
import { useTranslation } from 'react-i18next';
import { useAddComment } from '../../board/api.ts';
import { onDraftReset, resetDraft } from '../../lib/draft-store.ts';
import { arrivedIn, sameText } from '../../lib/unsent-comment.ts';
import { useUnsentComment } from './useUnsentComment.ts';
import type { CardDetail } from '../../board/types.ts';
import { ApiRequestError, errorText } from '../../lib/api.ts';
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
              <CommentText comment={comment} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
type Comment = CardDetail['comments'][number];

/** A comment of Runlane in the reader's language, every other one as it was written. */
export function CommentText({ comment }: { comment: Comment }) {
  const system = useSystemText()(comment);
  if (!system) return <MarkdownView text={comment.body} />;
  const { rest, bold } = systemEntry(system.value.code);
  const at = comment.body.indexOf('\n\n');
  const words = <SystemSegments segments={system.segments} />;
  return (
    <>
      {/* Set like the stored Markdown would be. */}
      <div className="markdown break-words whitespace-pre-wrap">
        <p>{bold ? <b>{words}</b> : words}</p>
      </div>
      {rest && at >= 0 && <MarkdownView text={comment.body.slice(at + 2)} />}
    </>
  );
}
const isRefusal = (error: unknown) =>
  error instanceof ApiRequestError &&
  error.status >= 400 &&
  error.status < 500 &&
  ![401, 408, 429].includes(error.status);
export function CommentForm({
  detail,
  commentOnly = false,
}: {
  detail: CardDetail;
  commentOnly?: boolean;
}) {
  const { t } = useTranslation('card');
  const me = useQuery(meQuery).data;
  const add = useAddComment(detail.card.ref);
  const action = useRunAction();
  const { waiting, question } = useQuestion(detail);
  // Only a waiting run takes an answer; everything else is a plain comment.
  const answering = !commentOnly && !!waiting;
  // Per account: what one typed is not offered to the next one in this tab.
  const draftKey = detail.card.id + ':comment:' + (me?.id ?? '');
  const unsent = useUnsentComment(me?.id, detail.card.id, draftKey);
  const [body, change] = useStoredText(draftKey);
  // It may have arrived after all, sent by another tab or before an answer got lost.
  const arrived = !!unsent.held && !!arrivedIn(detail.comments, unsent.held, me?.id);
  useEffect(() => {
    if (!arrived || !unsent.held) return;
    if (sameText(body, unsent.held.body)) resetDraft(draftKey, '');
    unsent.drop(unsent.held.body);
  });
  // A panel that was closed and opened again learns here that its text arrived.
  useEffect(() => onDraftReset(draftKey, change));
  // Also what such an earlier panel sent is still on its way; `true` means: waits for the network.
  const onTheWay = useMutationState({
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
  const busy = add.isPending || action.isPending || onTheWay.length > 0;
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
    const known = unsent.keep(
      body,
      detail.comments.map((c) => c.id),
    );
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
        : add.mutateAsync({ body, kind: 'comment', cardId: detail.card.id, known });
    // Clear only what arrived, also if the panel was closed meanwhile.
    const answered = !commentOnly && !!waiting;
    sent.then(
      () => {
        unsent.drop(body);
        resetDraft(draftKey, '');
        if (answered) notify(t(isPractice ? 'demo:practice.replied' : 'workspace:answerSaved'));
      },
      // A clear refusal ends it; a lost session or answer does not.
      (error: unknown) => {
        if (isRefusal(error)) unsent.drop(body);
      },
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
          if (!e.target.value.trim() && unsent.held) unsent.drop(unsent.held.body);
          change(e.target.value);
        }}
        className="field-sizing-content max-h-[24dvh] flex-1 min-w-0"
      />
      {(onTheWay.some(Boolean) || (!busy && unsent.held && sameText(body, unsent.held.body))) && (
        <p role="status" className="order-last w-full text-sm text-muted">
          {t(onTheWay.some(Boolean) ? 'comment.waiting' : 'comment.unsent')}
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
