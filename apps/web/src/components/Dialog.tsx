import { Glyph } from './Glyph.tsx';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Modal built on the native `<dialog>` (focus trap, Escape, inert background). `side` shows it as a
 * panel at the right edge, on phones full screen.
 */
export function Dialog({
  title,
  onClose,
  side = false,
  workspace = false,
  expanded = false,
  accessibleTitle,
  titleIcon,
  heading,
  footer,
  children,
}: {
  title: string;
  onClose: () => void;
  side?: boolean;
  workspace?: boolean;
  expanded?: boolean;
  accessibleTitle?: string;
  titleIcon?: ReactNode;
  /** Extra content next to the title. */
  heading?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    const opener = document.activeElement;
    dialog.showModal();
    // React's `autoFocus` runs before the dialog is open; fields ask for focus with `data-autofocus`.
    const field = dialog.querySelector<HTMLElement>('[data-autofocus]');
    if (field) field.focus();
    else if (!workspace) dialog.focus();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [workspace]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={accessibleTitle ? undefined : titleId}
      aria-label={accessibleTitle}
      tabIndex={-1}
      // A second Escape without any other input closes a dialog natively, without `cancel`.
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          event.preventDefault();
          onClose();
        }
      }}
      onCancel={(event) => {
        event.stopPropagation();
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        // A press on the backdrop targets the dialog element itself.
        if (event.target === ref.current) onClose();
      }}
      className={
        workspace
          ? 'rl-modal'
          : `bg-surface text-text outline-none backdrop:bg-black/40 ${
              side
                ? expanded
                  ? 'm-0 ml-auto h-dvh max-h-none w-full max-w-[68rem] border-l border-border'
                  : 'm-0 ml-auto h-dvh max-h-none w-full max-w-none border-l border-border sm:w-[40rem]'
                : 'm-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-md rounded-panel border border-border'
            }`
      }
    >
      {workspace ? (
        <div>
          <div className="between">
            <h2 id={titleId} className={titleIcon ? 'dialog-title' : undefined}>
              {titleIcon}
              {title}
            </h2>
            <button
              type="button"
              className="quiet dialog-close"
              aria-label={t('close')}
              onClick={onClose}
            >
              <Glyph name="X" />
            </button>
          </div>
          {children}
        </div>
      ) : (
        <div className={`flex flex-col ${side ? 'h-full' : 'max-h-[90dvh]'}`}>
          <header className="flex items-center gap-2 border-b border-border py-1 pr-2 pl-4">
            <h2 id={titleId} className="min-w-0 truncate font-semibold">
              {title}
            </h2>
            {heading}
            <button
              type="button"
              className="ml-auto size-11 shrink-0 cursor-pointer rounded-control text-2xl hover:bg-surface-2"
              aria-label={t('close')}
              onClick={onClose}
            >
              ×
            </button>
          </header>
          <div
            className={`flex min-h-0 flex-col gap-4 overflow-y-auto p-4 ${footer ? 'flex-1 sm:p-6 [&>*]:shrink-0' : ''}`}
          >
            {children}
          </div>
          {footer}
        </div>
      )}
    </dialog>
  );
}
