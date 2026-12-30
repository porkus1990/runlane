/** Durable, text-free notifications about an order. The authority is always the
 * current order and the recipient's current access, never a delivery receipt. */
import { createHash } from 'node:crypto';
import { newId, type DeliveryChannel, type DeliveryRow } from '@runlane/db';
import type { Card } from '@runlane/shared';
import type { AppContext } from '../context.ts';
import { decisionDetails } from '../automation/conventions.ts';
import { fourEyesState } from '../approvals/four-eyes.ts';
import type { Mandate } from '../automation/store.ts';
import { readSettings } from './settings.ts';
import { readPrefs } from './prefs.ts';
import type { Message } from './channels.ts';

const day = 86400000;
const urgent = new Set([
  'external_unknown',
  'release_unhealthy',
  'merge_unverified',
  'source_changed',
  'revoked',
  'scope',
  'child_limit',
  'failed',
  'checks_failed',
  'tests_failed',
]);
type Category = 'decision' | 'risk' | 'done' | 'digest';
const words = {
  de: {
    decision: 'Entscheidung erforderlich',
    risk: 'Dringende Prüfung erforderlich',
    done: 'Auftrag abgeschlossen',
    digest: 'Tagesübersicht',
    body: 'Öffne Runlane für die aktuellen Details.',
    total: 'Abgeschlossene Aufträge',
  },
  en: {
    decision: 'Decision required',
    risk: 'Urgent review required',
    done: 'Task completed',
    digest: 'Daily summary',
    body: 'Open Runlane for the latest details.',
    total: 'Completed tasks',
  },
};
const prefix = 'order:';
export const isOrderNotice = (row: DeliveryRow) => !!row.alert_code?.startsWith(prefix);
function revision(m: Mandate) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        m.root_id,
        m.intent.version,
        m.intent.reason,
        m.intent.since,
        m.intent.run_id,
      ]),
    )
    .digest('hex')
    .slice(0, 32);
}
function category(m: Mandate) {
  if (m.intent.state === 'done' && !m.intent.parent_id) return 'done';
  if (m.intent.state === 'decision') return urgent.has(m.intent.reason) ? 'risk' : 'decision';
  return null;
}
function event(kind: Category) {
  return kind === 'decision' ? 'waiting' : kind === 'risk' ? 'failed' : 'done';
}

export function deferPush(ctx: AppContext, row: DeliveryRow, now: number) {
  if (row.channel !== 'push' || !row.user_id) return;
  const quiet = readPrefs(ctx, row.user_id).events.quiet;
  if (!quiet) return;
  const hour = new Date(now).getUTCHours();
  const { from, until } = quiet;
  if (from < until ? hour >= from && hour < until : hour >= from || hour < until)
    return Math.floor(now / day) * day + until * 3600000 + (hour >= until ? day : 0);
}

function target(ctx: AppContext, m: Mandate, card: Card, user: string | null, kind: Category) {
  const project = ctx.repos.projects.get(card.project_id);
  if (card.archived || !project || project.archived) return false;
  const pref = event(kind);
  if (!user) return kind !== 'digest' && readSettings(ctx).events[pref];
  const repo = ctx.repos;
  if (!repo.access.hasProjectAccess(user, project.id)) return false;
  const account = repo.users.get(user);
  if (!account || account.must_change_password) return false;
  const owner = account.role === 'owner';
  const role = repo.access.membership(user, project.id)?.role;
  const { scope, events } = readPrefs(ctx, user);
  if (scope === 'off' || !events[pref]) return false;
  const mine = card.assignee === 'user:' + user || m.owner === 'user:' + user;
  if (scope === 'mine' && !mine) return false;
  if (kind === 'done' || kind === 'digest') return Boolean(events.daily) === (kind === 'digest');
  const reason = m.intent.reason;
  if (reason === 'approval') {
    const run = m.intent.run_id ? repo.runs.get(m.intent.run_id) : undefined;
    return (
      !!run &&
      run.status === 'awaiting_approval' &&
      (owner || role === 'reviewer' || role === 'lead') &&
      !fourEyesState(ctx, project, run, 'user:' + user).blocked
    );
  }
  if (reason === 'question') {
    const current = decisionDetails(ctx, card);
    return !!current && (owner || current.responsible === 'user:' + user);
  }
  return owner;
}

export function orderNotices(ctx: AppContext, now: () => number) {
  const repo = ctx.repos;
  function enqueue(cardId: string, channels: DeliveryChannel[]) {
    const m = repo.automation.byCard(cardId);
    const c = repo.cards.get(cardId);
    if (!m || !c) return false;
    const kind = category(m);
    if (!kind) return false;
    const time = Date.parse(m.intent.since ?? m.updated_at);
    const date = new Date(time).toISOString().slice(0, 10);
    let queued = false;
    function add(channel: DeliveryChannel, user: string | null) {
      if (!m || !c) return;
      const type = kind === 'done' && user && readPrefs(ctx, user).events.daily ? 'digest' : kind;
      if (!type || !target(ctx, m, c, user, type)) return;
      const digest = type === 'digest';
      const code = prefix + type + ':' + (digest ? date : revision(m));
      const key = [code, channel, user, ...(digest ? [] : [cardId, m.root_id])];
      // Keep the delivery API's ULID format. Every completion in a UTC digest
      // shares the same timestamp and suffix, even across a process restart.
      const suffix = createHash('sha256').update(JSON.stringify(key)).digest();
      let index = 0;
      const id = newId(digest ? Date.parse(date) : time, () => suffix[index++]! / 256);
      const scheduled = digest ? Math.floor(time / day) * day + day + 8 * 3600000 : now();
      if (
        repo.notificationDeliveries.createOnce(id, {
          user_id: user,
          channel,
          alert_code: code,
          card_id: digest ? null : cardId,
          run_id: digest ? null : m.intent.run_id,
          event_kind:
            type === 'risk'
              ? 'failed'
              : type === 'decision'
                ? m.intent.reason === 'approval'
                  ? 'approval'
                  : 'question'
                : 'done',
          next_attempt_at: new Date(scheduled).toISOString(),
        })
      )
        queued = true;
    }
    for (const channel of channels) add(channel, null);
    for (const user of repo.pushDevices.userIds()) add('push', user);
    return queued;
  }
  // Only current, visible completions count. No title, question, identifier or
  // decision token ever enters a lock-screen preview or its link.
  function message(row: DeliveryRow): Message | null {
    const [, kind, version] = row.alert_code?.split(':') ?? [];
    const label = words[readSettings(ctx).language];
    if (kind === 'digest' && row.user_id) {
      const projects = repo.projects
        .list()
        .filter((p) => repo.access.hasProjectAccess(row.user_id!, p.id))
        .map((p) => p.id);
      if (!projects.length) return null;
      const total = repo.automation.inProjects(projects).filter((m) => {
        if (category(m) !== 'done' || (m.intent.since ?? m.updated_at).slice(0, 10) !== version)
          return false;
        const c = repo.cards.get(m.card_id);
        return c && target(ctx, m, c, row.user_id, 'digest');
      }).length;
      return total
        ? { title: 'Runlane · ' + label.digest, body: label.total + ' · ' + total, path: '/' }
        : null;
    }
    const m = row.card_id ? repo.automation.byCard(row.card_id) : null;
    if (!m || revision(m) !== version || category(m) !== kind || row.run_id !== m.intent.run_id)
      return null;
    const c = repo.cards.get(m.card_id);
    if (!c || !kind || !target(ctx, m, c, row.user_id, kind as Category)) return null;
    return {
      title: 'Runlane · ' + label[kind as Category],
      body: label.body,
      path: kind === 'done' ? '/' : '/inbox',
    };
  }
  return { enqueue, message };
}
