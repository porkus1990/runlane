/**
 * How the one state of a card (`state` from the server) looks: colour, label and sentence. Nothing
 * here decides what a card is; it only puts words to the codes the server sends.
 */
import type { TFunction } from 'i18next';
import type { CardState, WorkStateId } from '@runlane/shared/work-state';
import { formatDateTime } from '../../i18n/format.ts';

export const STATE_TONE: Record<WorkStateId, string> = {
  run: 'blue',
  wait: 'gray',
  limit: 'amber',
  hold: 'gray',
  check: 'blue',
  merge: 'purple',
  ask: 'amber',
  you: 'red',
  done: 'green',
};

/** Holds that are not a pause have a word of their own. */
const HOLD_LABELS: Record<string, string> = {
  scheduled: 'scheduled',
  series: 'scheduled',
  children: 'followUps',
  handoff: 'handover',
  plan_handoff: 'handover',
};

function until(value: string) {
  const sameDay = new Date(value).toDateString() === new Date().toDateString();
  return formatDateTime(value, {
    ...(sameDay ? {} : { day: 'numeric', month: 'numeric' }),
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function stateLabel(t: TFunction, state: CardState): string {
  if (state.id === 'limit' && state.until)
    return t('state:label.limitUntil', { time: until(state.until) });
  if (state.id === 'ask' && state.code !== 'question') return t('state:label.approval');
  if (state.code === 'dependency')
    return state.waitsFor
      ? t('state:label.waitsFor', { card: state.waitsFor })
      : t('state:label.waitsCard');
  const hold = state.id === 'hold' ? HOLD_LABELS[state.code] : undefined;
  return t('state:label.' + (hold ?? state.id));
}

/** `name`: who `changed` the task. */
export function stateSentence(t: TFunction, state: CardState, name?: string): string {
  if (state.detail) return t('state:with.detail', { detail: state.detail });
  if (state.code === 'dependency' && state.waitsFor)
    return t('state:with.dependency', { card: state.waitsFor });
  if (state.code === 'changed' && name) return t('state:with.changed', { name });
  return t('state:code.' + state.code);
}
