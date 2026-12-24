import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  ATTACHMENT_ACCEPT,
  ATTACHMENT_LIMITS,
  isImageType,
  type CardAttachment,
} from '@runlane/shared/attachments';
import { api, ApiRequestError, errorText } from '../../lib/api.ts';
import { activeLanguage } from '../../i18n/index.ts';
import { isPractice } from '../../lib/practice.ts';
import { Button } from '../Button.tsx';
import { useConfirm } from '../Confirmation.tsx';
import { Icon } from '../Icon.tsx';
import { Recovery } from '../Recovery.tsx';

/** Files of a card: pick (on a phone camera or gallery), drop or paste; images as preview. */
export function Attachments({ cardRef, canEdit }: { cardRef: string; canEdit: boolean }) {
  const { t } = useTranslation('attachments');
  const client = useQueryClient();
  const confirm = useConfirm();
  const input = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLElement>(null);
  const [over, setOver] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  // Below `card`, so every change of the card refreshes the list, also from another tab.
  const queryKey = ['card', cardRef.toUpperCase(), 'attachments'];
  const list = useQuery({
    queryKey,
    enabled: !isPractice,
    queryFn: () =>
      api<{ attachments: CardAttachment[] }>(`/cards/${cardRef}/attachments`).then(
        (r) => r.attachments,
      ),
  });
  const refresh = () => client.invalidateQueries({ queryKey: ['card', cardRef.toUpperCase()] });
  const upload = useMutation({
    mutationFn: async (files: File[]) => {
      const failed: string[] = [];
      for (const file of files) {
        const name = file.name || 'bild.png';
        try {
          if (file.size > ATTACHMENT_LIMITS.bytes) {
            throw new ApiRequestError(413, 'attachments.too_large');
          }
          await api(`/cards/${cardRef}/attachments?name=${encodeURIComponent(name)}`, {
            method: 'POST',
            body: file,
          });
        } catch (error) {
          failed.push(t('failed', { name, reason: errorText(t, error) }));
        }
      }
      return failed;
    },
    onSuccess: setProblems,
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/attachments/${id}`, { method: 'DELETE' }),
    onSettled: refresh,
  });
  const add = (files: Iterable<File>) => {
    const chosen = [...files];
    if (chosen.length && canEdit) upload.mutate(chosen);
  };
  const addRef = useRef(add);
  useEffect(() => {
    addRef.current = add;
  });

  // A screenshot from the clipboard, wherever the focus is in the card. Text stays text.
  useEffect(() => {
    if (!canEdit || isPractice) return;
    const paste = (event: ClipboardEvent) => {
      const data = event.clipboardData;
      if (!data?.files.length || data.getData('text/plain')) return;
      if (!area.current?.offsetParent) return;
      event.preventDefault();
      addRef.current(data.files);
    };
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  }, [canEdit]);

  const files = list.data ?? [];
  if (isPractice || (!canEdit && !files.length && !list.error)) return null;
  const size = (bytes: number) => {
    const mb = bytes >= 1024 * 1024;
    const value = new Intl.NumberFormat(activeLanguage(), { maximumFractionDigits: 1 }).format(
      mb ? bytes / 1024 / 1024 : Math.max(1, Math.round(bytes / 1024)),
    );
    return t(mb ? 'size.mb' : 'size.kb', { value });
  };
  return (
    <section
      ref={area}
      aria-label={t('title')}
      className={
        'mb-5 flex flex-col gap-2 border-t border-border pt-4' +
        (over ? ' rounded-panel outline-2 outline-dashed outline-accent' : '')
      }
      onDragOver={(event) => {
        if (!canEdit || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        if (!canEdit || !event.dataTransfer.files.length) return;
        event.preventDefault();
        setOver(false);
        add(event.dataTransfer.files);
      }}
    >
      <h2 className="text-lg font-semibold">
        {t('title')} <span className="tk-count">{files.length}</span>
      </h2>
      {list.error && <Recovery error={list.error} />}
      {!!files.length && (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2">
          {files.map((file) => {
            const url = `/api/attachments/${file.id}`;
            const image = isImageType(file.mime_type);
            return (
              <li
                key={file.id}
                className="flex min-w-0 flex-col rounded-panel border border-border"
              >
                <a
                  href={url}
                  {...(image ? { target: '_blank', rel: 'noopener' } : { download: file.filename })}
                  aria-label={t(image ? 'open' : 'download', { name: file.filename })}
                  className="flex h-28 items-center justify-center overflow-hidden rounded-t-panel bg-surface-2"
                >
                  {image ? (
                    <img
                      src={url}
                      alt={file.filename}
                      loading="lazy"
                      className="h-full w-full object-contain"
                    />
                  ) : (
                    <span className="font-semibold text-muted uppercase">
                      {file.filename.slice(file.filename.lastIndexOf('.') + 1)}
                    </span>
                  )}
                </a>
                <div className="flex items-center gap-1 pl-2">
                  <span className="min-w-0 flex-1 text-sm">
                    <span className="block truncate" title={file.filename}>
                      {file.filename}
                    </span>
                    <span className="text-muted">{size(file.size)}</span>
                  </span>
                  {canEdit && (
                    <button
                      type="button"
                      className="grid min-h-11 min-w-11 cursor-pointer place-items-center text-muted"
                      aria-label={t('remove', { name: file.filename })}
                      title={t('remove', { name: file.filename })}
                      disabled={remove.isPending}
                      onClick={() =>
                        void confirm({
                          message: t('confirm', { name: file.filename }),
                          confirmLabel: t('delete'),
                        }).then((yes) => yes && remove.mutate(file.id))
                      }
                    >
                      <Icon name="trash" />
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {problems.map((problem) => (
        <p key={problem} role="alert" className="text-danger">
          {problem}
        </p>
      ))}
      {remove.error && (
        <p role="alert" className="text-danger">
          {errorText(t, remove.error)}
        </p>
      )}
      {canEdit && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            variant="secondary"
            disabled={upload.isPending}
            onClick={() => input.current?.click()}
          >
            {upload.isPending ? t('uploading') : t('add')}
          </Button>
          <input
            ref={input}
            type="file"
            multiple
            hidden
            accept={ATTACHMENT_ACCEPT}
            onChange={(event) => {
              add(event.target.files ?? []);
              event.target.value = '';
            }}
          />
          <p className="min-w-0 flex-1 basis-60 text-sm text-muted">{t('hint')}</p>
        </div>
      )}
    </section>
  );
}
