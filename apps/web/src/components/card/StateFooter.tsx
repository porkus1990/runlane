/** The footer of a card with a state: exactly the buttons the server offers. */
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import type { CardState } from '@runlane/shared/work-state';
import { StateActions, type StateHandlers } from '../../automation/state/StateActions.tsx';
import type { ApiCard, BoardData } from '../../board/types.ts';
import { resolvePermissions } from '../../lib/permissions.ts';

export function StateFooter({
  card,
  board,
  state,
  planId,
  close,
  ...handlers
}: StateHandlers & {
  card: ApiCard;
  board: BoardData;
  state: CardState;
  planId?: string | null | undefined;
  close?: (() => void) | undefined;
}) {
  const { t } = useTranslation(['orders', 'common']);
  const rights = resolvePermissions(board.permissions);
  return (
    <footer className="tk-footer">
      <div className="tk-actions">
        <span className="tk-cap" />
        {close && (
          <button className="btn tk-dismiss" onClick={close}>
            {t('common:close')}
          </button>
        )}
        {planId && (
          <Link
            className="btn"
            to={'/projects/' + board.project.slug + '/planning'}
            search={{ plan: planId }}
          >
            {t('planLink')}
          </Link>
        )}
        {!card.archived && (
          <StateActions
            card={card}
            state={state}
            mayReview={rights.admin || rights.review}
            {...handlers}
          />
        )}
      </div>
    </footer>
  );
}
