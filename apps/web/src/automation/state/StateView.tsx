/** Badge, sentence and buttons of a card state, the same wherever a card shows up. */
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CardState, WorkAction } from '@runlane/shared/work-state';
import { peopleQuery } from '../../board/people.ts';
import { Button } from '../../components/Button.tsx';
import { actorName } from '../../components/card/actor.ts';
import { STATE_TONE, stateLabel, stateSentence } from './cardState.ts';

export function StateBadge({ state }: { state: CardState }) {
  const { t } = useTranslation('state');
  return (
    <span className={'pill state-pill ' + STATE_TONE[state.id]} data-state={state.id}>
      <i />
      {stateLabel(t, state)}
    </span>
  );
}

/** Longer texts are cut; `clamp` is for places that are a link or a tile and open the card. */
const LONG = 160;

export function StateSentence({
  state,
  projectId,
  clamp = false,
  className = '',
}: {
  state: CardState;
  /** Names who changed the task. */
  projectId?: string;
  clamp?: boolean;
  className?: string;
}) {
  const { t } = useTranslation(['state', 'card']);
  const [all, setAll] = useState(false);
  const people = useQuery({
    ...peopleQuery(projectId ?? ''),
    enabled: !!projectId && !!state.by,
  }).data?.people;
  const name = state.by
    ? (people?.find((p) => 'user:' + p.id === state.by)?.name ?? actorName(t, state.by))
    : undefined;
  const text = stateSentence(t, state, name);
  const long = !clamp && (text.length > LONG || text.split('\n').length > 3);
  return (
    <span className={'block min-w-0 [overflow-wrap:anywhere] ' + className}>
      <span
        className={
          clamp ? 'line-clamp-2' : long && !all ? 'line-clamp-3' : 'block whitespace-pre-line'
        }
      >
        {text}
      </span>
      {long && (
        <button
          type="button"
          className="underline"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {t(all ? 'state:less' : 'state:more')}
        </button>
      )}
    </span>
  );
}

/**
 * The buttons the server offers. `view_pr` and `open_pr` are links to the pull request; every other
 * action goes to `onAction`. A tile shows the main button only.
 */
export function StateButtonRow({
  state,
  prUrl,
  onAction,
  busy = false,
  primaryOnly = false,
  className = '',
}: {
  state: CardState;
  prUrl?: string | undefined;
  onAction: (action: WorkAction) => void;
  busy?: boolean;
  primaryOnly?: boolean;
  className?: string;
}) {
  const { t } = useTranslation('state');
  const button = (action: WorkAction, primary: boolean) => {
    const label = t('action.' + action);
    if (action === 'view_pr' || action === 'open_pr')
      return prUrl ? (
        <a
          key={action}
          className={(primary ? 'btn primary ' : 'btn ') + className}
          data-action={action}
          href={prUrl}
          target="_blank"
          rel="noreferrer"
        >
          {label}
        </a>
      ) : null;
    return (
      <Button
        key={action}
        variant={primary ? 'primary' : 'secondary'}
        className={(primary ? 'brand ' : '') + className}
        data-action={action}
        disabled={busy}
        onClick={() => onAction(action)}
      >
        {label}
      </Button>
    );
  };
  return (
    <>
      {!primaryOnly && state.secondary.map((action) => button(action, false))}
      {state.primary && button(state.primary, true)}
    </>
  );
}
