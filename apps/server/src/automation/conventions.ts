import { DECIDE_ALONE } from '@runlane/prompts';
import { questionChoicesSchema, type Actor } from '@runlane/shared';
import type { Card, Run } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { assertRunKnowledgeCurrent, runKnowledgeEntries } from '../planning/context.ts';
import { runService } from '../runs/service.ts';
import { dialogOf, isParked, openQuestion } from '../runs/state.ts';
import {
  active,
  getPolicy,
  guard,
  scopeError,
  hash,
  isOwner,
  standing,
  type Mandate,
} from './store.ts';
import { acceptCard } from './handling.ts';
import { zeroPoint } from './owner.ts';

// A question can request a named fact. Never infer consent from similar wording,
// imported documentation or suggested options, even if they look equivalent.
const questions = new Map([
  ['Welche Zeilenenden verwendet das Projekt?', /^(LF|CRLF)$/],
  ['Which line endings does this project use?', /^(LF|CRLF)$/],
  ['Welche Node-Version verwendet das Projekt?', /^v?[0-9]{1,2}(?:[.][0-9]{1,3}){0,2}$/],
  ['Which Node version does this project use?', /^v?[0-9]{1,2}(?:[.][0-9]{1,3}){0,2}$/],
  [
    'Welches Testframework verwendet das Projekt?',
    /^(vitest|jest|pytest|phpunit|node:test|playwright)$/i,
  ],
  [
    'Which test framework does this project use?',
    /^(vitest|jest|pytest|phpunit|node:test|playwright)$/i,
  ],
  ['Welche Zeichenkodierung verwendet das Projekt?', /^UTF-8$/i],
  ['Which character encoding does this project use?', /^UTF-8$/i],
  ['Welchen Paketmanager verwendet das Projekt?', /^(npm|pnpm|yarn|bun)$/],
  ['Which package manager does this project use?', /^(npm|pnpm|yarn|bun)$/],
  ['Welche Einrückung verwendet das Projekt?', /^(2 Leerzeichen|4 Leerzeichen|Tabs)$/],
  ['Which indentation does this project use?', /^(2 spaces|4 spaces|Tabs)$/],
]);
export function answerConvention(ctx: AppContext, m: Mandate, c: Card, r: Run) {
  if (
    m.origin === 'plan' ||
    m.intent.run_id !== r.id ||
    !active(m.intent) ||
    guard(ctx, m, c, getPolicy(ctx, c.project_id)) ||
    ctx.repos.projects.get(c.project_id)?.defaults.four_eyes ||
    ctx.repos.projects.get(c.project_id)?.defaults.independent_approval ||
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

// An agent's recommendation is display data only. It never grants access or
// substitutes for an approval, regardless of phrasing.
export function decisionDetails(ctx: AppContext, c: Card) {
  const m = ctx.repos.automation.byCard(c.id);
  if (!m?.intent.run_id || !active(m.intent)) return null;
  const r = ctx.repos.runs.get(m.intent.run_id);
  if (!r || r.status !== 'needs_input' || dialogOf(ctx, r).answerId !== null) return null;
  const author = 'agent:' + r.id;
  const q = ctx.repos.cardComments
    .listByCard(c.id)
    .findLast((v) => v.kind === 'question' && v.author === author);
  if (!q) return null;
  const event = ctx.repos.cardEvents
    .listByCard(c.id)
    .findLast(
      (e) => e.type === 'question_options' && e.actor === author && e.payload.question_id === q.id,
    );
  const choices = questionChoicesSchema.safeParse(event?.payload.choices).data;
  const recommended = choices?.options.find((o) => o.id === choices.recommended_option_id);
  const user = c.assignee?.startsWith('user:') ? c.assignee.slice(5) : null;
  const role = user ? ctx.repos.access.membership(user, c.project_id)?.role : null;
  const ownerOnly =
    /(?:zahl|konto|geld|bezahl|kosten|recht|erlaub|freigab|passwort|zugriff|abo\b|bill|pay|subscri|permission|role|access|password|token|secret|deploy|production|migration)/i.test(
      JSON.stringify([q.body, choices]),
    );
  const assigned =
    !ownerOnly &&
    user &&
    ctx.repos.access.hasProjectAccess(user, c.project_id) &&
    (role === 'developer' || role === 'lead') &&
    !ctx.repos.users.get(user)?.must_change_password;
  return {
    question_id: q.id,
    question: q.body,
    options: choices?.options.map((o) => o.label) ?? [],
    recommended: recommended?.label ?? null,
    consequence:
      choices?.options
        .flatMap((o) => (o.consequence ? [o.label + ' – ' + o.consequence] : []))
        .join('\n') ||
      choices?.rationale ||
      '',
    responsible: assigned ? 'user:' + user : m.owner,
  };
}
export function checkAnswerAuthority(ctx: AppContext, r: Run, actor: Actor, questionId?: string) {
  const a = ctx.repos.automation;
  if (!a.operation('run:' + r.id)) return;
  const c = ctx.repos.cards.get(r.card_id);
  if (c) acceptCard(ctx, c, actor);
  const m = a.byCard(r.card_id);
  if (
    !m ||
    !c ||
    !active(m.intent) ||
    m.intent.run_id !== r.id ||
    guard(ctx, m, c, getPolicy(ctx, c.project_id), true)
  )
    throw scopeError();
  const decision = decisionDetails(ctx, c);
  if (
    !decision ||
    decision.question_id !== questionId ||
    (actor !== 'system' && !isOwner(ctx, actor) && actor !== decision.responsible)
  )
    throw scopeError();
}

/**
 * A question in a project that works by itself goes back to the agent once: it decides, unless the
 * matter needs a person. If it asks again, the question stays for the owner.
 */
export function letAgentDecide(ctx: AppContext, m: Mandate, c: Card, r: Run): boolean {
  const p = getPolicy(ctx, c.project_id);
  if (
    m.origin !== 'user' ||
    m.intent.run_id !== r.id ||
    !active(m.intent) ||
    !standing(p) ||
    guard(ctx, m, c, p) ||
    r.status !== 'needs_input' ||
    !isParked(ctx, r) ||
    !openQuestion(ctx, r.id)
  )
    return false;
  const q = ctx.repos.cardComments
    .listByCard(c.id)
    .findLast((v) => v.kind === 'question' && v.author === 'agent:' + r.id);
  // Once per new start of the counters.
  const operation = 'decide:' + hash([m.root_id, c.id, zeroPoint(ctx, c.id)]);
  if (!q || ctx.repos.automation.operation(operation)) return false;
  runService(ctx).answer(r.id, DECIDE_ALONE, 'system', { question_id: q.id });
  ctx.repos.automation.operations.create({
    card_id: c.id,
    root_id: m.root_id,
    operation,
    state: 'confirmed',
    fingerprint: hash([q.id]),
  });
  return true;
}
