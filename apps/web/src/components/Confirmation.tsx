import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from './Dialog.tsx';
import { Glyph } from './Glyph.tsx';

type Request = { message: string; resolve: (accepted: boolean) => void };
const Confirmation = createContext<((request: Request) => () => void) | null>(null);

// Keep the confirmation beside the workspace. It must remain in the modal layer
// even when opened from an editor, another dialog or a scrolling table.
export function ConfirmationProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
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
        <Dialog
          workspace
          title={t('confirmation.title')}
          titleIcon={<Glyph name="TriangleAlert" />}
          onClose={() => finish(false)}
        >
          <p className="confirm-message">{request.message}</p>
          <div className="confirm-choices">
            <button type="button" className="btn" data-autofocus onClick={() => finish(false)}>
              {t('confirmation.cancel')}
            </button>
            <button type="button" className="btn primary" onClick={() => finish(true)}>
              {t('confirmation.accept')}
            </button>
          </div>
        </Dialog>
      )}
    </Confirmation.Provider>
  );
}

export function useConfirm() {
  const ask = useContext(Confirmation);
  // Navigating away or removing a row while the question is open must cancel it.
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), []);
  return async (message: string) => {
    if (!ask || cancel.current) return false;
    const accepted = await new Promise<boolean>((resolve) => {
      cancel.current = ask({ message, resolve });
    });
    cancel.current = null;
    return accepted;
  };
}
