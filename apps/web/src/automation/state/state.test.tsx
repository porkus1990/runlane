/** Every state of a card: words, buttons for owner and member, and the fallback without one. */
import { renderToString } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { workState, type CardState, type WorkStateInput } from '@runlane/shared/work-state';
import type { WorkCard } from '@runlane/shared/workspace';
import i18next from '../../i18n/index.ts';

await i18next.changeLanguage('de');
import { needsYou, splitWork } from '../../components/home/inbox.ts';
import { lane } from '../../board/workspace.ts';
import { stateLabel, stateSentence, STATE_TONE } from './cardState.ts';
import { confirmedComplete } from './confirmComplete.ts';
import { StateButtonRow } from './StateView.tsx';
import { ApiRequestError } from '../../lib/api.ts';

const t = i18next.t.bind(i18next);
const owner = { owner: true, develop: true, review: true, answer: true };
const member = { owner: false, develop: true, review: true, answer: false };
const base: WorkStateInput = {
  order: { state: 'waiting', reason: 'queued' },
  run: null,
  cancelledBy: null,
  queueReason: null,
  pr: null,
  role: 'ready',
  approval: null,
  pluginPending: false,
  rights: owner,
};
const pr = { state: 'open', mergeable: true } as const;
const order = (reason: string, state = 'waiting') => ({ order: { state, reason } });

const cases: [string, Partial<WorkStateInput>, string, string[], string[]][] = [
  [
    'run',
    { run: { status: 'running', exit_reason: null } },
    'Läuft',
    ['Abbrechen', 'Lauf ansehen'],
    ['Abbrechen', 'Lauf ansehen'],
  ],
  ['wait', order('global_limit'), 'Wartet auf freien Platz', ['Stoppen'], []],
  ['limit', order('usage_limit'), 'Wartet aufs Limit', ['Stoppen'], []],
  ['hold', order('paused', 'paused'), 'Pausiert', ['Stoppen'], []],
  [
    'check',
    { ...order('checks_pending', 'review'), pr },
    'Wird geprüft',
    ['PR ansehen', 'Mergen'],
    ['PR ansehen'],
  ],
  [
    'merge',
    { ...order('merge_yours', 'review'), pr },
    'Bereit zum Mergen',
    ['Änderungen ansehen', 'Agent weitermachen lassen', 'Erledigt', 'Mergen'],
    ['Änderungen ansehen', 'PR öffnen'],
  ],
  [
    'question',
    { run: { status: 'needs_input', exit_reason: null } },
    'Frage an dich',
    ['Agent entscheiden lassen', 'Antworten'],
    [],
  ],
  [
    'approval',
    { run: { status: 'awaiting_approval', exit_reason: null }, approval: 'pending' },
    'Freigabe nötig',
    ['Entscheiden'],
    ['Entscheiden'],
  ],
  [
    'you',
    { ...order('open_points', 'decision'), pr },
    'Du bist dran',
    ['Agent weitermachen lassen', 'Mergen', 'Erledigt'],
    [],
  ],
  ['done', { ...order('merged', 'done'), role: 'done' }, 'Erledigt', [], []],
];

const buttons = (state: CardState) =>
  [
    ...renderToString(
      <StateButtonRow state={state} prUrl="https://github.com/o/r/pull/1" onAction={vi.fn()} />,
    ).matchAll(/data-action="[a-z_]+"[^>]*>([^<]+)</g),
  ].map((m) => m[1]);

test.each(cases)('%s: label and buttons', (_name, input, label, forOwner, forMember) => {
  const state = workState({ ...base, ...input })!;
  expect(stateLabel(t, state)).toBe(label);
  expect(buttons(state)).toEqual(forOwner);
  expect(buttons(workState({ ...base, ...input, rights: member })!)).toEqual(forMember);
  expect(stateSentence(t, state)).not.toContain('code.');
  expect(STATE_TONE[state.id]).toBeTruthy();
  // No button twice and never more than one main button.
  expect(new Set(forOwner).size).toBe(forOwner.length);
});

test('one main button, and only it on a tile', () => {
  const state = workState({ ...base, ...order('merge_yours', 'review'), pr })!;
  const html = renderToString(<StateButtonRow state={state} primaryOnly onAction={vi.fn()} />);
  expect(html.match(/data-action/g)).toHaveLength(1);
  expect(html).toContain('brand');
});

test('words that need a detail: time, card, name and what is open', () => {
  const state = (patch: Partial<CardState>): CardState => ({
    id: 'hold',
    code: 'dependency',
    primary: null,
    secondary: [],
    needsYou: false,
    ...patch,
  });
  expect(stateLabel(t, state({ waitsFor: 'DEMO-2' }))).toBe('Wartet auf DEMO-2');
  expect(stateLabel(t, state({ code: 'scheduled' }))).toBe('Geplant');
  expect(stateLabel(t, state({ id: 'limit', until: '2099-01-02T09:30:00.000Z' }))).toMatch(
    /^Wartet aufs Limit \(bis .*\d{2}:\d{2}\)$/,
  );
  expect(stateSentence(t, state({ code: 'open_points', detail: 'Der Test.' }))).toBe(
    'Noch offen: Der Test.',
  );
  expect(stateSentence(t, state({ code: 'changed' }), 'Alex')).toBe(
    'Alex hat die Aufgabe geändert.',
  );
});

const card = (patch: Partial<WorkCard>): WorkCard => ({
  id: '1',
  project_id: 'p',
  title: 'Probe',
  ref: 'DEMO-1',
  status: null,
  role: 'waiting',
  pending: false,
  scheduled: false,
  blocked: false,
  missingBody: false,
  missingRepo: false,
  ...patch,
});

test('"needs you" and the lane follow the state; without one the old rules stay', () => {
  const merge = workState({ ...base, ...order('merge_yours', 'review'), pr })!;
  const wait = workState({ ...base, ...order('queued') })!;
  // The old fields say "waiting"; the state says a person is needed.
  const asked = card({ state: merge, intentState: 'review', attention_kind: 'waiting' });
  expect(needsYou(asked)).toBe('state');
  expect(lane(asked)).toBe('attention');
  expect(needsYou(card({ state: wait, status: 'failed' }))).toBeNull();
  expect(lane(card({ state: wait, status: 'queued' }))).toBe('open');
  const work = splitWork([], [asked, card({ id: '2', ref: 'DEMO-2' })], 2);
  expect(work.cards.map((c) => c.id)).toEqual(['1']);
  expect(work.waiting.map((c) => c.id)).toEqual(['2']);
  expect(work.waitingCount).toBe(1);

  expect(needsYou(card({ status: 'failed' }))).toBe('failed');
  expect(needsYou(card({}))).toBeNull();
  expect(lane(card({ status: 'queued' }))).toBe('running');
});

test('"Done" asks once and repeats with the confirmation; "no" changes nothing', async () => {
  const refused = () =>
    new ApiRequestError(409, 'automation.confirm_complete', { running: true, open_pr: true });
  for (const accepted of [true, false]) {
    const send = vi.fn(async (confirm: boolean) => {
      if (!confirm) throw refused();
    });
    const ask = vi.fn(async () => accepted);
    expect(await confirmedComplete(t, ask, 'DEMO-1', send)).toBe(accepted);
    expect(ask).toHaveBeenCalledOnce();
    expect(send.mock.calls.map((c) => c[0])).toEqual(accepted ? [false, true] : [false]);
  }
  const other = new ApiRequestError(409, 'automation.active');
  await expect(confirmedComplete(t, vi.fn(), 'DEMO-1', () => Promise.reject(other))).rejects.toBe(
    other,
  );
});
