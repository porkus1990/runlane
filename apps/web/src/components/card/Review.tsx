import { ScreenshotCompare } from './ScreenshotCompare.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isFinalStatus } from '@werkbank/shared';
import { api } from '../../lib/api.ts';
import { meQuery } from '../../lib/auth.ts';
import type { ApiCard } from '../../board/types.ts';
import { cardRunsQuery, useRunAction } from '../../runs/api.ts';
import { Button } from '../Button.tsx';
import { Dialog } from '../Dialog.tsx';
import { Glyph } from '../Glyph.tsx';
import { Recovery } from '../Recovery.tsx';
import { TextAction } from '../run/TextAction.tsx';
interface Changes {
  sha: string;
  url: string;
  base: string;
  checks: 'success' | 'pending' | 'failure' | 'none';
  files: { filename: string; additions: number; deletions: number; patch?: string }[];
}
const modes = ['before', 'after', 'diff'] as const;
type Mode = (typeof modes)[number];

export function Review({ card }: { card: ApiCard }) {
  const { t } = useTranslation('card');
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>('diff');
  const [body, setBody] = useState('');
  const [rework, setRework] = useState(false);
  const owner = useQuery(meQuery).data?.role === 'owner';
  const client = useQueryClient();
  const latest = useQuery(cardRunsQuery(card.ref)).data?.runs.at(-1);
  const path = '/cards/' + card.id + '/pull-request/';
  const read = useMutation({ mutationFn: () => api<Changes>(path + 'review') });
  const send = useMutation({
    mutationFn: ({ sha, url }: Changes) =>
      api(path + 'review', { method: 'POST', body: { sha, url, body } }),
    onSuccess: () => setBody(''),
  });
  const accept = useMutation({
    mutationFn: ({ sha, url, base, checks }: Changes) =>
      api(path + 'accept', { method: 'POST', body: { sha, url, base, checks } }),
    onSuccess: async () => {
      await Promise.all(
        ['board', 'projects', 'card'].map((key) => client.invalidateQueries({ queryKey: [key] })),
      );
      setOpen(false);
    },
  });
  const revise = useRunAction();
  const data = read.data;
  const error = read.error ?? send.error ?? accept.error ?? revise.error;
  const pending = send.isPending || accept.isPending || revise.isPending;
  const canChange = owner && (!latest || isFinalStatus(latest.status));
  return (
    <>
      <Button
        variant="secondary"
        onClick={() => {
          setOpen(true);
          send.reset();
          accept.reset();
          revise.reset();
          setRework(false);
          setMode('diff');
          read.mutate();
        }}
      >
        {t('review.title')}
      </Button>
      {open && (
        <Dialog title={t('review.title')} onClose={() => setOpen(false)} side expanded>
          {read.isPending && <p>{t('common:loading')}</p>}
          {data && (
            <>
              <h1 className="text-2xl font-semibold break-words">{card.title}</h1>
              <div className="ws-review">
                <section className="min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="font-mono text-xs">
                      {data.sha.slice(0, 10)} · {t('review.files', { count: data.files.length })}
                    </span>
                    <div className="ws-tabs">
                      {modes.map((m) => (
                        <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>
                          {t('workspace:' + m)}
                        </button>
                      ))}
                    </div>
                  </div>
                  <p className="my-3 text-xs text-muted">
                    {t('workspace:excerpts')} {t('review.limit')}
                  </p>
                  {data.files.map((f) => (
                    <details
                      key={f.filename + mode}
                      open={mode !== 'diff'}
                      className="border-t border-border"
                    >
                      <summary className="cursor-pointer break-all py-3 text-sm font-medium">
                        {f.filename} <span className="text-success">+{f.additions}</span>{' '}
                        <span className="text-danger">−{f.deletions}</span>
                      </summary>
                      <pre className="max-h-96 max-w-full overflow-auto rounded-control bg-bg p-2 text-xs">
                        {f.patch
                          ?.split('\n')
                          .filter(
                            (line) =>
                              mode === 'diff' || !line.startsWith(mode === 'before' ? '+' : '-'),
                          )
                          .map((line, i) => (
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
                              {mode === 'diff' ? line : line.replace(/^[-+ ]/, '')}
                              {'\n'}
                            </span>
                          )) ?? t('review.binary')}
                      </pre>
                    </details>
                  ))}
                  <ScreenshotCompare />
                  <div className="mt-5 grid gap-2">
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
                      disabled={pending}
                    />
                    <Button
                      variant="secondary"
                      disabled={!body.trim() || pending}
                      onClick={() => send.mutate(data)}
                    >
                      {t('review.post')}
                    </Button>
                    {send.isSuccess && <p role="status">{t('review.sent')}</p>}
                  </div>
                </section>
                <section className="ws-panel flex flex-col gap-4 self-start p-5 text-sm">
                  <h2 className="text-lg font-semibold">{t('workspace:report')}</h2>
                  <a
                    href={data.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-2 underline"
                  >
                    <Glyph name="GitPullRequest" />
                    PR #{card.pr?.number} · {data.base}
                  </a>
                  <div className="flex items-center gap-2">
                    <Glyph name={data.checks === 'success' ? 'CircleCheck' : 'CircleAlert'} />
                    {t('board:checks.' + (data.checks ?? 'none'))}
                  </div>
                  {latest && (
                    <p>
                      {t('workspace:latest')} · {latest.executor} ·{' '}
                      {t('runs:status.' + latest.status)}
                    </p>
                  )}
                  {latest?.result && (
                    <div className="whitespace-pre-wrap">
                      {latest.result.summary}
                      {latest.result.tests && (
                        <p>
                          {latest.result.tests.command} ·{' '}
                          {t(latest.result.tests.passed ? 'workspace:pass' : 'workspace:fail')}
                        </p>
                      )}
                    </div>
                  )}
                  {card.acceptance && (
                    <div>
                      <strong>{t('acceptance')}</strong>
                      <p className="whitespace-pre-wrap">{card.acceptance}</p>
                    </div>
                  )}
                  {canChange && (
                    <>
                      <Button
                        className="brand"
                        disabled={pending || !['success', 'none'].includes(data.checks)}
                        onClick={() => {
                          if (confirm(t('workspace:confirm'))) accept.mutate(data);
                        }}
                      >
                        {t('workspace:accept')}
                      </Button>
                      <p className="text-xs text-muted">{t('workspace:noMerge')}</p>
                      {latest && (
                        <Button
                          variant="secondary"
                          aria-expanded={rework}
                          disabled={pending}
                          onClick={() => setRework(!rework)}
                        >
                          {t('workspace:revise')}
                        </Button>
                      )}
                      {latest && rework && (
                        <TextAction
                          label={t('runs:rework.label')}
                          submit={t('runs:rework.send')}
                          pending={pending}
                          onSubmit={(feedback) =>
                            revise.mutate(
                              { type: 'rework', id: latest.id, feedback },
                              { onSuccess: () => setOpen(false) },
                            )
                          }
                        />
                      )}
                    </>
                  )}
                </section>
              </div>
            </>
          )}
          {error && <Recovery error={error} />}
        </Dialog>
      )}
    </>
  );
}
