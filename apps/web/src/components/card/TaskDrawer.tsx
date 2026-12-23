import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, useLayoutEffect, useEffectEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { boardQuery, cardQuery, projectsQuery } from '../../board/api.ts';
import { workspaceQuery } from '../../board/workspace.ts';
import { Glyph, ProjectGlyph, KIND_ICONS } from '../Glyph.tsx';
import { Recovery } from '../Recovery.tsx';
import { StaleBanner } from '../StaleBanner.tsx';
import { useConfirm } from '../Confirmation.tsx';
import { useUnsavedInput } from '../../lib/unsaved.ts';
import { WorkBadge } from '../home/Overview.tsx';
import { TaskEditor } from './TaskEditor.tsx';
import '../../styles/task.css';
import '../../styles/ticket.css';

interface Props {
  slug: string;
  cardRef: string;
  order: string[];
  onOpen: (next: string) => void;
  onClose: () => void;
}

export default function TaskDrawer({ slug, cardRef, order, onOpen, onClose }: Props) {
  const { t } = useTranslation('card');
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [closing, setClosing] = useState(false);
  const [notice, setNotice] = useState('');
  const detail = useQuery(cardQuery(cardRef));
  const board = useQuery(boardQuery(slug));
  const projects = useQuery(projectsQuery);
  const card = detail.data?.card;
  const item = useQuery({
    ...workspaceQuery,
    select: (rows) => (card ? rows.byId.get(card.id) : undefined),
  }).data;
  const project = board.data?.project;
  const error = board.error ?? detail.error;
  const index = order.indexOf(cardRef);
  const previous = index > 0 ? order[index - 1] : undefined;
  const next = index >= 0 ? order[index + 1] : undefined;
  const confirm = useConfirm();
  const unsaved = useUnsavedInput(dialog);
  const close = () => setClosing(true);
  // Escape and a click beside the panel ask before they drop input no draft covers.
  const dismiss = () => {
    if (!unsaved()) return close();
    void confirm(t('common:confirmation.discard')).then((accepted) => accepted && close());
  };
  const closeAfterAnimation = useEffectEvent(onClose);
  useLayoutEffect(() => {
    const el = dialog.current!;
    const opener = document.activeElement;
    el.showModal();
    el.querySelector<HTMLButtonElement>('.tk-close')?.focus({ preventScroll: true });
    return () => {
      el.close();
      if (opener instanceof HTMLElement && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(
      () => closeAfterAnimation(),
      matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 260,
    );
    return () => window.clearTimeout(timer);
  }, [closing]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 1800);
    return () => clearTimeout(timer);
  }, [notice]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      setNotice(t('drawer.copied'));
    } catch {
      setNotice(t('drawer.failed'));
    }
  };
  const icon = (name: string, label: string, action: (() => void) | undefined, style = '') => (
    <button
      type="button"
      className={'tk-icon ' + style}
      title={label}
      aria-label={label}
      disabled={!action}
      onClick={action}
    >
      <Glyph name={name} />
    </button>
  );
  return (
    <dialog
      className={'editor tk-drawer' + (expanded ? ' tk-big' : '') + (closing ? ' tk-closing' : '')}
      aria-label={cardRef}
      ref={dialog}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        dismiss();
      }}
      onPointerDown={(e) => {
        if (
          e.target === e.currentTarget &&
          e.clientX < e.currentTarget.getBoundingClientRect().left
        ) {
          e.preventDefault();
          dismiss();
        }
      }}
      onKeyDown={(e) => {
        if (e.defaultPrevented || (e.target as HTMLElement).closest('dialog') !== dialog.current)
          return;
        if (e.key === 'Escape') {
          // A select's own picker gets Escape first. Once closed, native
          // dialog cancellation still handles Escape from the same field.
          if ((e.target as HTMLElement).closest('option,select')) return;
          e.preventDefault();
          e.stopPropagation();
          dismiss();
        }
        if (
          e.altKey &&
          ['ArrowDown', 'ArrowUp'].includes(e.key) &&
          !(e.target as HTMLElement).closest('input,textarea,select')
        ) {
          e.preventDefault();
          const target = e.key === 'ArrowDown' ? next : previous;
          if (target) onOpen(target);
        }
      }}
    >
      <header className="tk-bar">
        <div className="tk-bread">
          <ProjectGlyph small index={projects.data?.findIndex((p) => p.id === project?.id) ?? 0} />
          <b>{project?.name ?? slug}</b>
          <Glyph name="ChevronRight" size={15} />
          {card && (
            <span className="tk-kind">
              <Glyph name={KIND_ICONS[card.kind]} size={15} />
            </span>
          )}
          <h1>{cardRef}</h1>
        </div>
        {icon('Link2', t('drawer.copy'), copy, 'tk-copy')}
        {item && <WorkBadge card={item} />}
        <div className="tk-nav">
          {icon('ChevronUp', t('drawer.previous'), previous ? () => onOpen(previous) : undefined)}
          {icon('ChevronDown', t('drawer.next'), next ? () => onOpen(next) : undefined)}
          <span className="tk-divider" />
          {icon(
            expanded ? 'Minimize2' : 'Maximize2',
            t(expanded ? 'drawer.reduce' : 'drawer.expand'),
            () => setExpanded(!expanded),
            'tk-expand',
          )}
          {icon('X', t('common:close'), close, 'tk-close')}
        </div>
      </header>
      {notice && (
        <div role="status" className="tk-notice">
          {notice}
        </div>
      )}
      {error && board.data && detail.data && (
        <StaleBanner
          error={error}
          readAgain={() => {
            void board.refetch();
            void detail.refetch();
          }}
        />
      )}
      {!board.data || !detail.data ? (
        error ? (
          <Recovery error={error} />
        ) : (
          <p className="p-6" role="status">
            {t('common:loading')}
          </p>
        )
      ) : detail.data.card.project_id !== board.data.project.id ? (
        <p className="p-6">{t('common:notFound.title')}</p>
      ) : (
        <TaskEditor
          key={detail.data.card.id}
          board={board.data}
          detail={detail.data}
          onOpen={onOpen}
          onClose={close}
        />
      )}
    </dialog>
  );
}
