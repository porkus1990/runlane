import { Glyph } from './Glyph.tsx';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useCanConfirm, useConfirm } from './Confirmation.tsx';
import { useUnsavedInput } from '../lib/unsaved.ts';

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
  role,
  describedBy,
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
  /** `alertdialog` for confirmations of destructive actions. */
  role?: 'alertdialog';
  /** Id of the element that describes the dialog. */
  describedBy?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const confirm = useConfirm();
  const canConfirm = useCanConfirm();
  const unsaved = useUnsavedInput(ref);
  // Escape and a click beside the dialog are easy to hit by accident; they ask first.
  const dismiss = () => {
    if (!canConfirm || !unsaved()) return onClose();
    void confirm(t('confirmation.discard')).then((accepted) => accepted && onClose());
  };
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
      role={role}
      aria-labelledby={accessibleTitle ? undefined : titleId}
      aria-label={accessibleTitle}
      aria-describedby={describedBy}
      tabIndex={-1}
      // A second Escape without any other input closes a dialog natively, without `cancel`.
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          event.preventDefault();
          dismiss();
        }
      }}
      onCancel={(event) => {
        event.stopPropagation();
        event.preventDefault();
        dismiss();
      }}
      onPointerDown={(event) => {
        // A press on the backdrop targets the dialog element itself.
        if (event.target === ref.current) {
          // Without this the press would move the focus out of the question that opens.
          event.preventDefault();
          dismiss();
        }
      }}
      className={
        workspace
          ? 'rl-modal'
          : `form-dialog bg-surface text-text outline-none ${
              side
                ? expanded
                  ? 'm-0 ml-auto h-dvh max-h-none w-full max-w-[68rem] border-l border-border'
                  : 'm-0 ml-auto h-dvh max-h-none w-full max-w-none border-l border-border sm:w-[40rem]'
                : 'form-modal m-auto max-h-[90dvh]'
            }`
      }
    >
      {workspace ? (
        <div>
          <div className="between">
            <h2 id={titleId}>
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
          <header className="form-heading">
            <h2 id={titleId} className="min-w-0">
              {title}
            </h2>
            {heading}
            <button type="button" className="form-close" aria-label={t('close')} onClick={onClose}>
              <Glyph name="X" />
            </button>
          </header>
          <div
            className={`form-content flex min-h-0 flex-col gap-4 overflow-y-auto ${footer ? 'flex-1 [&>*]:shrink-0' : ''}`}
          >
            {children}
          </div>
          {footer}
        </div>
      )}
    </dialog>
  );
}
