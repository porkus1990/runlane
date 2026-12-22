import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { isFinalStatus } from '@werkbank/shared';
import type { ApiCard } from '../../board/types.ts';
import { api } from '../../lib/api.ts';
import { meQuery } from '../../lib/auth.ts';
import { cardRunsQuery, useRunAction } from '../../runs/api.ts';
import { AgentIcon, Glyph } from '../Glyph.tsx';
import { Dialog } from '../Dialog.tsx';
import { Recovery } from '../Recovery.tsx';
import { ReviewImage } from './ReviewImage.tsx';
import { ScreenshotCompare } from './ScreenshotCompare.tsx';
import type { Changes } from './Review.tsx';

type Side = 'before' | 'after';
type Report = Changes & {
  requireChecks?: boolean;
  previewPath?: string;
  previewSize?: { width: number; height: number };
  screenshots?: Partial<Record<Side, string>>;
  title?: string;
};
export function ReviewPage({ card, close }: { card: ApiCard; close: () => void }) {
  const { t } = useTranslation('workspace');
  const [mode, setMode] = useState<Side | 'diff'>('after');
  const [dialog, setDialog] = useState('');
  const [feedback, setFeedback] = useState('');
  const [comment, setComment] = useState('');
  const [failed, setFailed] = useState<Side>();
  const owner = useQuery(meQuery).data?.role === 'owner';
  const client = useQueryClient();
  const history = useQuery(cardRunsQuery(card.ref));
  const latest = history.data?.runs.at(-1);

  const path = '/cards/' + card.id + '/pull-request/';
  const read = useQuery({
    queryKey: ['review', card.id, card.pr?.url],
    queryFn: () => api<Report>(path + 'review'),
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const send = useMutation({
    mutationFn: ({ sha, url }: Changes) =>
      api(path + 'review', { method: 'POST', body: { sha, url, body: comment } }),
    onSuccess: () => setComment(''),
  });
  const accept = useMutation({
    mutationFn: ({ sha, url, base, checks }: Changes) =>
      api(path + 'accept', {
        method: 'POST',
        body: { sha, url, base, checks, acceptance: card.acceptance },
      }),
    onSuccess: async () => {
      await Promise.all(
        ['board', 'projects', 'card'].map((key) => client.invalidateQueries({ queryKey: [key] })),
      );
      close();
    },
  });
  const revise = useRunAction();
  const data = read.data;
  if (read.error || history.error) return <Recovery error={read.error ?? history.error} />;
  if (!data || !history.data) return <p>{t('common:loading')}</p>;
  const current =
    latest?.status === 'succeeded' &&
    latest.result?.revision === data.sha &&
    latest.result.pr_url === data.url;
  const result = current ? latest?.result : undefined;
  const needsChecks = data.checks === 'none' && data.requireChecks !== false;
  const pending = send.isPending || accept.isPending || revise.isPending;
  const canChange = owner && (!latest || isFinalStatus(latest.status));
  const image = mode === 'diff' || mode === failed ? null : data.screenshots?.[mode];
  const executor = latest?.executor ?? card.agent_config.executor;
  const agent =
    executor === 'codex-cli'
      ? 'Codex'
      : executor
        ? t('card:agent.names.' + executor, { defaultValue: executor })
        : 'GitHub';
  const lines = (result?.tests?.output?.trim() || '').split('\n').filter(Boolean);
  const checks = [
    ...(!result?.tests || data.checks !== 'success'
      ? [
          {
            label: needsChecks ? t('git:errors.checks_required') : t('board:checks.' + data.checks),
            ok: data.checks === 'success',
          },
        ]
      : []),
    ...(result?.tests
      ? (lines.length ? lines.slice(0, 8) : [result.tests.command]).map((label) => ({
          label,
          ok: !!result.tests?.passed,
        }))
      : []),
    ...(result?.open_points ?? []).map((label) => ({ label, ok: false })),
  ];
  return (
    <div className="grid detail">
      <section>
        <div className="panel pad">
          <div className="between">
            <h2>{t('changes')}</h2>
            <div className="tabs">
              {(['before', 'after', 'diff'] as const).map((side) => (
                <button
                  key={side}
                  aria-pressed={mode === side}
                  className={side === mode ? 'sel' : ''}
                  onClick={() => setMode(side)}
                >
                  {t(side)}
                </button>
              ))}
            </div>
          </div>
          <p>{result?.summary || data.title || card.body}</p>
          {image && image.startsWith('data:image/png;base64,') ? (
            <div className="preview">
              <div className="browser">
                <i />
                <i />
                <i />
                {(data.previewPath ?? new URL(data.url).pathname.slice(1)).replaceAll('/', ' / ')}
              </div>
              <ReviewImage
                key={mode}
                size={data.previewSize}
                src={image}
                alt={t(mode)}
                onError={() => {
                  if (mode !== 'diff') setFailed(mode);
                }}
              />
            </div>
          ) : (
            <>
              {mode !== 'diff' && <p className="tiny">{t('noImage', { side: t(mode) })}</p>}
              <div className="diff">
                {data.files.map((f) => (
                  <div key={f.filename}>
                    <b>{f.filename}</b>
                    {f.patch
                      ?.split('\n')
                      .filter(
                        (line) =>
                          mode === 'diff' || !line.startsWith(mode === 'before' ? '+' : '-'),
                      )
                      .map((line, i) => (
                        <pre
                          key={i}
                          style={{ overflowWrap: 'anywhere' }}
                          className={
                            mode === 'diff'
                              ? line.startsWith('+')
                                ? 'green'
                                : line.startsWith('-')
                                  ? 'red'
                                  : ''
                              : ''
                          }
                        >
                          {mode === 'diff' ? line : line.replace(/^[-+ ]/, '')}
                        </pre>
                      )) ?? t('card:review.binary')}
                  </div>
                ))}
              </div>
            </>
          )}
          <div className="meta">
            <Glyph name="GitPullRequest" size={16} />
            <a href={data.url} target="_blank" rel="noreferrer">
              {'PR #' + card.pr?.number}
            </a>
            <span>·</span>
            {t('card:review.files', { count: data.files.length })}
            <span>·</span>
            <b className="green">{'+' + data.files.reduce((sum, f) => sum + f.additions, 0)}</b>
            <b className="red">{'−' + data.files.reduce((sum, f) => sum + f.deletions, 0)}</b>
          </div>
          {mode === 'diff' && (
            <>
              <p className="tiny">{t('card:review.limit')}</p>
              <div className="editor">
                <ScreenshotCompare />
              </div>
              <label>
                {t('card:review.comment')}
                <textarea
                  value={comment}
                  onChange={(e) => {
                    setComment(e.target.value);
                    send.reset();
                  }}
                  maxLength={20000}
                />
              </label>
              <button
                className="btn"
                disabled={!comment.trim() || pending}
                onClick={() => send.mutate(data)}
              >
                {t('card:review.post')}
              </button>
              {send.isSuccess && <p role="status">{t('card:review.sent')}</p>}
              {send.error && <Recovery error={send.error} />}
            </>
          )}
        </div>
      </section>
      <section>
        <div className="panel pad">
          <h2>{t('report')}</h2>
          <div className="flex reviewer">
            <AgentIcon executor={executor ?? ''} />
            {agent} <em>{'· ' + data.sha.slice(0, 7)}</em>
          </div>
          <hr />
          {checks.map(({ label, ok }, i) => (
            <div key={i} className={'test ' + (ok ? 'green' : 'amber')}>
              <Glyph name={ok ? 'CircleCheck' : 'CircleAlert'} size={17} />
              <span>{label}</span>
            </div>
          ))}
          {!current && latest?.result && <p className="tiny">{t('previousRevision')}</p>}
          {card.acceptance && (
            <p className="tiny">
              {t('card:acceptance')} · {card.acceptance}
            </p>
          )}
          <hr />
          {canChange && (
            <>
              <div className="decide">
                <button
                  className="btn primary"
                  disabled={pending || needsChecks || !['success', 'none'].includes(data.checks)}
                  onClick={() => setDialog('accept')}
                >
                  <Glyph name="Check" size={16} />
                  {t('accept')}
                </button>
                <button
                  className="btn"
                  disabled={pending || !latest}
                  onClick={() => setDialog('revise')}
                >
                  <Glyph name="MessageCircle" size={16} />
                  {t('revise')}
                </button>
              </div>
              <p className="tiny">{t('noMerge')}</p>
            </>
          )}
        </div>
      </section>
      {dialog === 'accept' && (
        <Dialog workspace title={t('accept') + '?'} onClose={() => setDialog('')}>
          <p>{t('confirm')}</p>
          {accept.error && <Recovery error={accept.error} />}
          <button className="btn primary" disabled={pending} onClick={() => accept.mutate(data)}>
            {t('finish')}
          </button>
        </Dialog>
      )}
      {dialog === 'revise' && latest && (
        <Dialog workspace title={t('revise')} onClose={() => setDialog('')}>
          <label>
            {t('brief', { agent })}
            <textarea
              data-autofocus
              value={feedback}
              onChange={(e) => setFeedback(e.target.value)}
            />
          </label>
          {revise.error && <Recovery error={revise.error} />}
          <button
            className="btn primary"
            disabled={pending || !feedback.trim()}
            onClick={() =>
              revise.mutate(
                { type: 'rework', id: latest.id, feedback: feedback.trim() },
                { onSuccess: close },
              )
            }
          >
            {t('revise')}
          </button>
        </Dialog>
      )}
    </div>
  );
}
