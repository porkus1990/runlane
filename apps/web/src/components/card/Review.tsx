import { Recovery } from '../Recovery.tsx';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Dialog } from '../Dialog.tsx';
interface Changes {
  sha: string;
  url: string;
  files: { filename: string; additions: number; deletions: number; patch?: string }[];
}
export function Review({ id }: { id: string }) {
  const { t } = useTranslation('card');
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState('');
  const path = '/cards/' + id + '/pull-request/review';
  const read = useMutation({ mutationFn: () => api<Changes>(path) });
  const send = useMutation({
    mutationFn: ({ sha, url }: Changes) => api(path, { method: 'POST', body: { sha, url, body } }),
    onSuccess: () => setBody(''),
  });
  const error = read.error ?? send.error;
  const data = read.data;
  return (
    <>
      <Button
        variant="secondary"
        onClick={() => {
          setOpen(true);
          send.reset();
          read.mutate();
        }}
      >
        {t('review.title')}
      </Button>
      {open && (
        <Dialog title={t('review.title')} onClose={() => setOpen(false)} side>
          {read.isPending && <p>{t('common:loading')}</p>}
          {data && (
            <>
              <span className="font-mono text-xs">
                {data.sha.slice(0, 10)} · {t('review.files', { count: data.files.length })}
              </span>
              {data.files.map((f) => (
                <details key={f.filename}>
                  <summary className="cursor-pointer break-all py-2 text-sm font-medium">
                    {f.filename} <span className="text-success">+{f.additions}</span>{' '}
                    <span className="text-danger">−{f.deletions}</span>
                  </summary>
                  <pre className="max-h-96 max-w-full overflow-auto rounded-control bg-bg p-2 text-xs">
                    {f.patch?.split('\n').map((line, i) => (
                      <span
                        key={i}
                        className={
                          line.startsWith('+')
                            ? 'bg-success/10 text-success'
                            : line.startsWith('-')
                              ? 'bg-danger/10 text-danger'
                              : ''
                        }
                      >
                        {line}
                        {'\n'}
                      </span>
                    )) ?? t('review.binary')}
                  </pre>
                </details>
              ))}
              <p className="text-xs text-muted">{t('review.limit')}</p>
              <textarea
                className="min-h-28 rounded-control border border-border bg-bg p-3"
                aria-label={t('review.comment')}
                placeholder={t('review.comment')}
                value={body}
                maxLength={20000}
                onChange={(e) => {
                  setBody(e.target.value);
                  send.reset();
                }}
                disabled={send.isPending}
              />
              <Button disabled={!body.trim() || send.isPending} onClick={() => send.mutate(data)}>
                {t('review.post')}
              </Button>
              {send.isSuccess && <p role="status">{t('review.sent')}</p>}
            </>
          )}
          {error && <Recovery error={error} />}
        </Dialog>
      )}
    </>
  );
}
