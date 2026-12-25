/**
 * Comments Runlane writes itself: code and checked parameters for the reader's language, plus the
 * German words as `body`. Only server code calls this; no request can set a code.
 */
import {
  parseSystemText,
  renderSystemText,
  systemEntry,
  type Actor,
  type CardComment,
  type CommentKind,
  type SystemCode,
  type SystemParam,
} from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { findCard } from './common.ts';

const MAX_BODY = 20_000;

export interface SystemCommentOptions {
  kind?: CommentKind;
  actor?: Actor;
  /** Free text (Markdown) behind the headline; only for codes that take one. */
  rest?: string | undefined;
}

export function addSystemComment(
  ctx: AppContext,
  cardId: string,
  code: SystemCode,
  params?: Record<string, SystemParam>,
  { kind = 'comment', actor = 'system', rest }: SystemCommentOptions = {},
): CardComment {
  // Redacted before the check, which also cuts to the maximum lengths.
  const value = ctx.redactor.redactDeep({ code, ...(params && { params }) });
  // Often written while a run ends: a parameter that does not fit costs the translation, not the
  // comment or the end of the run.
  const text = parseSystemText(value);
  const german = renderSystemText('de', text ?? value);
  const headline = systemEntry(code).bold ? `**${german}**` : german;
  const body = ctx.redactor.redact([headline, rest].filter(Boolean).join('\n\n'));
  const { card, project } = findCard(ctx, cardId);
  const comment = ctx.repos.cardComments.create({
    card_id: card.id,
    author: actor,
    kind,
    body: body.slice(0, MAX_BODY),
    code: text?.code ?? null,
    params: text?.params ?? null,
  });
  ctx.events.publish({
    type: 'card.commented',
    project_id: project.id,
    data: { card_id: card.id, comment, actor },
  });
  return comment;
}
