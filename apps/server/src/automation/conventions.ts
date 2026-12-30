import type { Card, Run } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { assertRunKnowledgeCurrent, runKnowledgeEntries } from '../planning/context.ts';
import { runService } from '../runs/service.ts';
import { isParked, openQuestion } from '../runs/state.ts';
import { hash, isOwner, type Mandate } from './store.ts';

// A question can request a named fact. Never infer consent from similar wording,
// imported documentation or suggested options, even if they look equivalent.
const questions = new Map([
  ['Welchen Paketmanager verwendet das Projekt?', /^(npm|pnpm|yarn|bun)$/],
  ['Which package manager does this project use?', /^(npm|pnpm|yarn|bun)$/],
  ['Welche Einrückung verwendet das Projekt?', /^(2 Leerzeichen|4 Leerzeichen|Tabs)$/],
  ['Which indentation does this project use?', /^(2 spaces|4 spaces|Tabs)$/],
]);
export function answerConvention(ctx: AppContext, m: Mandate, c: Card, r: Run) {
  if (
    m.origin === 'plan' ||
    r.status !== 'needs_input' ||
    !isParked(ctx, r) ||
    !openQuestion(ctx, r.id)
  )
    return false;
  const q = ctx.repos.cardComments
    .listByCard(c.id)
    .findLast((v) => v.kind === 'question' && v.author === 'agent:' + r.id);
  if (
    !q ||
    !questions.has(q.body) ||
    ctx.repos.cardEvents
      .listByCard(c.id)
      .some((e) => e.type === 'question_options' && e.payload.question_id === q.id)
  )
    return false;
  assertRunKnowledgeCurrent(ctx, r.id, c);
  const matches = runKnowledgeEntries(ctx, c).filter((e) => e.content.title === 'FAQ: ' + q.body);
  const entry = matches[0];
  if (
    !entry ||
    matches.length !== 1 ||
    !isOwner(ctx, entry.actor) ||
    entry.content.type !== 'coding' ||
    entry.content.source.type !== 'manual' ||
    !entry.content.mandatory ||
    !questions.get(q.body)?.test(entry.content.text)
  )
    return false;
  const operation = 'knowledge:' + hash([m.root_id, c.id, q.body]);
  if (ctx.repos.automation.operation(operation)) return false;
  runService(ctx).answer(r.id, entry.content.text, 'system', { question_id: q.id });
  ctx.repos.automation.operations.create({
    card_id: c.id,
    root_id: m.root_id,
    operation,
    state: 'confirmed',
    fingerprint: hash([entry.entry_id, entry.version]),
  });
  ctx.repos.cardEvents.create({
    card_id: c.id,
    actor: 'system',
    type: 'automation.convention',
    payload: { question_id: q.id, entry_id: entry.entry_id, version: entry.version },
  });
  return true;
}
