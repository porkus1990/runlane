import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from './Dialog.tsx';
import { Glyph } from './Glyph.tsx';

export interface ConfirmOptions {
  message: string;
  title?: string;
  confirmLabel?: string;
  /** Asked as an `alertdialog`; the default for options, plain text questions are not. */
  destructive?: boolean;
}

/**
 * The one confirmation dialog (native `<dialog>`: focus trap, Escape, focus returns to the opener).
 * Focus starts on the safe choice. Use {@link useConfirm} for a yes/no question; render this
 * directly only when the confirmation needs own inputs.
 */
export function ConfirmationDialog({
  title,
  message,
  confirmLabel,
  destructive = false,
  busy = false,
  confirmDisabled = false,
  children,
  onConfirm,
  onCancel,
}: Omit<ConfirmOptions, 'message'> & {
  message: ReactNode;
  busy?: boolean;
  confirmDisabled?: boolean;
  /** Extra content below the message, e.g. a confirmation field or an error. */
  children?: ReactNode;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const messageId = useId();
  return (
    <Dialog
      workspace
      title={title ?? t('confirmation.title')}
      titleIcon={<Glyph name="TriangleAlert" />}
      role={destructive ? 'alertdialog' : undefined}
      describedBy={messageId}
      onClose={onCancel}
    >
      <p id={messageId} className="confirm-message">
        {message}
      </p>
      {children && <div className="confirm-body">{children}</div>}
      <div className="confirm-choices">
        <button type="button" className="btn" data-autofocus onClick={onCancel}>
          {t('confirmation.cancel')}
        </button>
        <button
          type="button"
          className={destructive ? 'btn danger' : 'btn primary'}
          disabled={busy || confirmDisabled}
          onClick={onConfirm}
        >
          {confirmLabel ?? t('confirmation.accept')}
        </button>
      </div>
    </Dialog>
  );
}

type Request = ConfirmOptions & { resolve: (accepted: boolean) => void };
const Confirmation = createContext<((request: Request) => () => void) | null>(null);

// Keep the confirmation beside the workspace. It must remain in the modal layer
// even when opened from an editor, another dialog or a scrolling table.
export function ConfirmationProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<Request | null>(null);
  const pending = useRef<Request | null>(null);
  useEffect(() => () => pending.current?.resolve(false), []);
  function finish(accepted: boolean) {
    pending.current?.resolve(accepted);
    pending.current = null;
    setRequest(null);
  }
  return (
    <Confirmation.Provider
      value={(next) => {
        if (pending.current) {
          next.resolve(false);
          return () => {};
        }
        pending.current = next;
        setRequest(next);
        return () => {
          if (pending.current === next) finish(false);
        };
      }}
    >
      {children}
      {request && (
        <ConfirmationDialog
          {...request}
          onConfirm={() => finish(true)}
          onCancel={() => finish(false)}
        />
      )}
    </Confirmation.Provider>
  );
}

/** Whether questions can be asked here; sign-in screens have no provider. */
export const useCanConfirm = () => useContext(Confirmation) !== null;

export function useConfirm() {
  const ask = useContext(Confirmation);
  // Navigating away or removing a row while the question is open must cancel it.
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), []);
  return async (question: string | ConfirmOptions) => {
    if (!ask || cancel.current) return false;
    const options =
      typeof question === 'string' ? { message: question } : { destructive: true, ...question };
    const accepted = await new Promise<boolean>((resolve) => {
      cancel.current = ask({ ...options, resolve });
    });
    cancel.current = null;
    return accepted;
  };
}
