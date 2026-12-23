import { useCallback, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from './Button.tsx';
import { Dialog } from './Dialog.tsx';

/**
 * Accessible confirmation on top of {@link Dialog} (native `<dialog>`: focus trap, Escape, focus
 * returns to the opener). Replaces `window.confirm`. Focus starts on the safe choice (cancel).
 */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  destructive = false,
  busy = false,
  confirmDisabled = false,
  children,
  onConfirm,
  onCancel,
}: {
  title?: string;
  message: ReactNode;
  confirmLabel?: string;
  destructive?: boolean;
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
      title={title ?? t('confirm.title')}
      onClose={onCancel}
      role={destructive ? 'alertdialog' : undefined}
      describedBy={messageId}
      footer={
        <div className="flex flex-wrap justify-end gap-2 border-t border-border p-4">
          <Button variant="secondary" data-autofocus onClick={onCancel}>
            {t('confirm.cancel')}
          </Button>
          <Button
            variant={destructive ? 'secondary' : 'primary'}
            className={destructive ? 'border-danger text-danger' : ''}
            disabled={busy || confirmDisabled}
            onClick={onConfirm}
          >
            {confirmLabel ?? t('confirm.ok')}
          </Button>
        </div>
      }
    >
      <p id={messageId} className="break-words">
        {message}
      </p>
      {children}
    </Dialog>
  );
}

export interface ConfirmOptions {
  message: string;
  title?: string;
  confirmLabel?: string;
  destructive?: boolean;
}

/**
 * Promise-based replacement for `window.confirm`: `if (await ask({ message })) …`. Render the
 * returned `dialog` once in the component.
 */
export function useConfirm(): {
  ask: (options: ConfirmOptions) => Promise<boolean>;
  dialog: ReactNode;
} {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((answer: boolean) => void) | null>(null);
  const settle = useCallback((answer: boolean) => {
    resolver.current?.(answer);
    resolver.current = null;
    setOptions(null);
  }, []);
  const ask = useCallback((next: ConfirmOptions) => {
    resolver.current?.(false);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
      setOptions(next);
    });
  }, []);
  const dialog = options && (
    <ConfirmDialog
      {...options}
      destructive={options.destructive ?? true}
      onConfirm={() => settle(true)}
      onCancel={() => settle(false)}
    />
  );
  return { ask, dialog };
}
