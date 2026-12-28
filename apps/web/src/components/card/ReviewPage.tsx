import { Fragment, lazy, Suspense, useState } from 'react';
import { useResultText } from '../system-text.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { isFinalStatus } from '@runlane/shared';
import type { ApiCard } from '../../board/types.ts';
import { api, ApiRequestError, errorText } from '../../lib/api.ts';
import { meQuery } from '../../lib/auth.ts';
import { isPractice } from '../../lib/practice.ts';
import { cardRunsQuery } from '../../runs/api.ts';
import { AgentIcon, Glyph } from '../Glyph.tsx';
import { Dialog } from '../Dialog.tsx';
import { Select } from '../Select.tsx';
import { MarkdownView } from '../MarkdownEditor.tsx';
import { Recovery } from '../Recovery.tsx';
import { PracticeReviewPreview } from './PracticeReviewPreview.tsx';
import { ReviewImage } from './ReviewImage.tsx';
import { ScreenshotCompare } from './ScreenshotCompare.tsx';
import type { Changes } from './Review.tsx';

const DiffView = lazy(() => import('../diff/DiffView.tsx'));

/** The merge method chosen last, for the next card. */
const METHOD_KEY = 'runlane.merge-method';

type Side = 'before' | 'after';
type Revision = Pick<Changes, 'sha' | 'url' | 'base' | 'checks'>;
type ReviewDialog =
  | { type: 'tools' }
  | { type: 'accept'; target: Revision; acceptance: string }
  | { type: 'revise'; target: Revision; runId: string };

const sameRevision = (shown: Revision, current: Revision) =>
  shown.sha === current.sha && shown.url === current.url && shown.base === current.base;

type Report = Changes & {
  requireChecks?: boolean;
  browserCheck?:
    | { status: 'unavailable' | 'failed' }
    | {
        status: 'passed';
        profile: string;
        testedAt: string;
        device: 'desktop' | 'mobile';
        screenshot: string;
      };
  previewPath?: string;
  previewSize?: { width: number; height: number };
  screenshots?: Partial<Record<Side, string>>;
  title?: string;
  practice?: { preview?: 'elevation'; acceptanceNote?: string; reworkSuggestion?: string };
};
export function ReviewPage({
  card,
  onDecisionStart,
  onDecision,
}: {
  card: ApiCard;
  onDecisionStart: () => void;
  onDecision: (decision: 'accept' | 'revise') => void;
}) {
  const { t } = useTranslation('workspace');
  const words = useResultText();
  const [mode, setMode] = useState<Side | 'diff'>('after');
  const [dialog, setDialog] = useState<ReviewDialog>();
  const [feedback, setFeedback] = useState<{ text: string; target: Revision }>();
  const [comment, setComment] = useState('');
  const [failed, setFailed] = useState<Side>();
  const [decision, setDecision] = useState<{
    type: 'accept' | 'merge' | 'revise';
    feedback?: string;
  }>();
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
  const [method, setMethod] = useState(() => localStorage.getItem(METHOD_KEY) ?? 'squash');
  const merge = useMutation({
    mutationFn: ({
      target: { sha, url, base, checks },
      acceptance,
    }: {
      target: Revision;
      acceptance: string;
    }) =>
      api(path + 'merge', { method: 'POST', body: { sha, url, base, checks, method, acceptance } }),
    onSuccess: async () => {
      localStorage.setItem(METHOD_KEY, method);
      setDecision({ type: 'merge' });
      onDecision('accept');
      setDialog(undefined);
      await Promise.all(
        ['board', 'projects', 'card'].map((key) => client.invalidateQueries({ queryKey: [key] })),
      );
    },
  });
  const send = useMutation({
    mutationFn: ({ sha, url }: Changes) =>
      api(path + 'review', { method: 'POST', body: { sha, url, body: comment } }),
    onSuccess: () => setComment(''),
  });
  const accept = useMutation({
    mutationFn: ({
      target: { sha, url, base, checks },
      acceptance,
    }: {
      target: Revision;
      acceptance: string;
    }) =>
      api(path + 'accept', {
        method: 'POST',
        body: { sha, url, base, checks, acceptance },
      }),
    onSuccess: async () => {
      setDecision({ type: 'accept' });
      onDecision('accept');
      setDialog(undefined);
      await Promise.all(
        ['board', 'projects', 'card'].map((key) => client.invalidateQueries({ queryKey: [key] })),
      );
    },
  });
  const revise = useMutation({
    mutationFn: async ({
      runId,
      target,
      request,
    }: {
      runId: string;
      target: Revision;
      request: string;
    }) => {
      if (!isPractice) {
        // Refresh the PR identity first, then continue the matching Runlane run.
        const current = await api<Revision>(path + 'review');
        if (!sameRevision(target, current)) throw new ApiRequestError(409, 'git.pr_changed');
      }
      await api(`/runs/${runId}/rework`, { method: 'POST', body: { feedback: request } });
    },
    onSuccess: (_result, { request }) => {
      setDecision({ type: 'revise', feedback: request });
      onDecision('revise');
      setDialog(undefined);
    },
    onSettled: () =>
      Promise.all(
        ['runs', 'board', 'card', 'projects'].map((key) =>
          client.invalidateQueries({ queryKey: [key] }),
        ),
      ),
  });
  const data = read.data;
  if (read.error || history.error) return <Recovery error={read.error ?? history.error} />;
  if (!data || !history.data) return <p>{t('common:loading')}</p>;
  const practice = isPractice ? data.practice : undefined;
  const isReviewed = (run: NonNullable<typeof latest>) =>
    run.status === 'succeeded' &&
    run.result?.revision === data.sha &&
    run.result.pr_url === data.url;
  const reviewedRun =
    decision?.type === 'revise'
      ? history.data.runs.findLast(isReviewed)
      : latest && isReviewed(latest)
        ? latest
        : undefined;
  const result = reviewedRun?.result;
  const openPoints = (result?.open_points ?? []).map((point) => words(result, point));
  const confirmation = isPractice
    ? practice?.acceptanceNote
      ? t('review-practice:acceptWithNote', { note: practice.acceptanceNote })
      : t('review-practice:accept')
    : [
        openPoints.length ? t('reviewOpenPoints', { points: openPoints.join(' · ') }) + '.' : '',
        t('review-live:merge', { pull: 'PR #' + card.pr?.number, base: data.base }),
        data.checks === 'not_run' ? t('review-live:notRun') : '',
      ]
        .filter(Boolean)
        .join(' ');
  const needsChecks = data.checks === 'none' && data.requireChecks !== false;
  const pending = merge.isPending || send.isPending || accept.isPending || revise.isPending;
  const canChange = owner && (!latest || isFinalStatus(latest.status));
  // Checks GitHub never started say nothing; then the agent's own green tests for this commit count.
  const notRun = data.checks === 'not_run';
  const canAccept =
    canChange &&
    !needsChecks &&
    (['success', 'none'].includes(data.checks) || (notRun && !!reviewedRun?.result?.tests?.passed));
  const canRevise = canChange && !!reviewedRun && !decision;
  const pullLabel = 'PR #' + card.pr?.number;
  const toolsLabel = t('review-live:tools', { pull: pullLabel });
  const closeDialog = () => setDialog(undefined);
  const refreshReview = () => {
    closeDialog();
    void read.refetch();
    void history.refetch();
  };
  const image = mode === 'diff' || mode === failed ? null : data.screenshots?.[mode];
  const practicePreview = mode !== 'diff' && practice?.preview === 'elevation';
  /** The PR may have moved since the changes were shown. */
  const assertSameRevision = async () => {
    onDecisionStart();
    const current = await api<Revision>(path + 'review');
    if (!sameRevision(data, current)) throw new ApiRequestError(409, 'git.pr_changed');
  };
  const showImage = !!image?.startsWith('data:image/png;base64,');
  const executor = reviewedRun?.executor ?? latest?.executor ?? card.agent_config.executor;
  const agent =
    executor === 'codex-cli'
      ? 'Codex'
      : executor
        ? t('card:agent.names.' + executor, { defaultValue: executor })
        : 'GitHub';
  const output = result?.tests?.output?.trim();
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
      ? [
          {
            label: t(result.tests.passed ? 'testsPassed' : 'testsFailed'),
            ok: result.tests.passed,
          },
        ]
      : []),
    ...openPoints.map((label) => ({ label, ok: false })),
  ];
  return (
    <div className="grid detail pull-review">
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
          <MarkdownView
            text={(result?.summary && words(result, result.summary)) || data.title || card.body}
          />
          {showImage || practicePreview ? (
            <div className="preview">
              <div className="browser">
                <i />
                <i />
                <i />
                {(data.previewPath ?? new URL(data.url).pathname.slice(1)).replaceAll('/', ' / ')}
              </div>
              {practicePreview ? (
                <PracticeReviewPreview after={mode === 'after'} />
              ) : (
                image && (
                  <ReviewImage
                    key={mode}
                    size={data.previewSize}
                    src={image}
                    alt={t(mode)}
                    onError={() => {
                      if (mode !== 'diff') setFailed(mode);
                    }}
                  />
                )
              )}
            </div>
          ) : (
            <>
              {mode !== 'diff' && <p className="tiny">{t('noImage', { side: t(mode) })}</p>}
              {(() => {
                const patches = (
                  <div className="diff">
                    {data.files.map((f) => (
                      <Fragment key={f.filename}>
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
                              {mode === 'diff'
                                ? line.replace(/^-/, '−')
                                : line.replace(/^[-+ ]/, '')}
                            </pre>
                          )) ?? t('card:review.binary')}
                      </Fragment>
                    ))}
                  </div>
                );
                // The stored changes of the matching run allow comments on lines.
                return mode === 'diff' && !isPractice && reviewedRun ? (
                  <Suspense fallback={patches}>
                    <DiffView
                      key={reviewedRun.id}
                      runId={reviewedRun.id}
                      status={reviewedRun.status}
                      canComment={canRevise}
                      beforeSend={assertSameRevision}
                      onStarted={() => {
                        setDecision({ type: 'revise' });
                        onDecision('revise');
                      }}
                      fallback={patches}
                    />
                  </Suspense>
                ) : (
                  patches
                );
              })()}
            </>
          )}
          <div className="meta">
            <Glyph name="GitPullRequest" size={16} />
            {isPractice ? (
              pullLabel
            ) : (
              <button
                type="button"
                aria-haspopup="dialog"
                aria-label={toolsLabel}
                title={toolsLabel}
                onClick={() => setDialog({ type: 'tools' })}
              >
                {pullLabel}
              </button>
            )}
            <span>·</span>
            {t('card:review.files', { count: data.files.length })}
            <span>·</span>
            <b className="green">{'+' + data.files.reduce((sum, f) => sum + f.additions, 0)}</b>
            <b className="red">{'−' + data.files.reduce((sum, f) => sum + f.deletions, 0)}</b>
          </div>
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
          {output && (
            <details className="test-output">
              <summary>{t('testOutput')}</summary>
              {result?.tests?.command && <code>{result.tests.command}</code>}
              <pre>{output}</pre>
            </details>
          )}
          {data.browserCheck &&
            (data.browserCheck.status === 'passed' ? (
              <details>
                <summary>
                  {t('browserPassed')} · {data.browserCheck.profile} · {data.browserCheck.device}
                </summary>
                <p className="tiny">
                  {t('beforeLogin')} ·{' '}
                  <time dateTime={data.browserCheck.testedAt}>
                    {new Date(data.browserCheck.testedAt).toLocaleString()}
                  </time>
                </p>
                <img src={data.browserCheck.screenshot} width="100%" alt={t('beforeLogin')} />
              </details>
            ) : (
              <p className="tiny amber">
                {t(data.browserCheck.status === 'failed' ? 'browserFailed' : 'browserMissing')}
              </p>
            ))}
          {!reviewedRun && latest?.result && <p className="tiny">{t('previousRevision')}</p>}
          {card.acceptance && (
            <details className="tiny">
              <summary>{t('card:acceptance')}</summary>
              <MarkdownView text={card.acceptance} />
            </details>
          )}
          <hr />
          {decision ? (
            <div role="status">
              <div className="flex">
                <Glyph name="CircleCheck" />
                {t(decision.type === 'revise' ? 'reworkRequested' : 'accepted')}
              </div>
              <p>
                {decision.feedback ??
                  t(decision.type === 'merge' ? 'review-live:merged' : 'pullRemainsOpen')}
              </p>
            </div>
          ) : (
            canChange && (
              <>
                {!canAccept && ['failure', 'pending'].includes(data.checks) && (
                  <p className="tiny !mb-3">{t('review-live:waitForChecks')}</p>
                )}
                {notRun && (
                  <p className="tiny !mb-3">
                    {t(canAccept ? 'review-live:notRun' : 'review-live:notRunNoTests')}
                  </p>
                )}
                <div className="decide">
                  <button
                    className="btn primary"
                    disabled={pending || !canAccept}
                    onClick={() => {
                      accept.reset();
                      merge.reset();
                      setDialog({ type: 'accept', target: data, acceptance: card.acceptance });
                    }}
                  >
                    <Glyph name="Check" size={16} />
                    {t(isPractice ? 'accept' : 'review-live:acceptMerge')}
                  </button>
                  <button
                    className="btn"
                    disabled={pending || !canRevise}
                    title={canRevise ? undefined : t('review-live:matchingRunRequired')}
                    onClick={() => {
                      if (!reviewedRun) return;
                      revise.reset();
                      if (!feedback || !sameRevision(feedback.target, data)) {
                        setFeedback({
                          text: (practice?.reworkSuggestion ?? openPoints.join('\n')).slice(
                            0,
                            20_000,
                          ),
                          target: data,
                        });
                      }
                      setDialog({ type: 'revise', target: data, runId: reviewedRun.id });
                    }}
                  >
                    <Glyph name="MessageCircle" size={16} />
                    {t('revise')}
                  </button>
                </div>
                <p className="tiny">
                  {isPractice ? t('noMerge') : t('review-live:mergeHint', { base: data.base })}
                </p>
              </>
            )
          )}
        </div>
      </section>
      {dialog?.type === 'tools' && !isPractice && (
        <Dialog workspace title={toolsLabel} onClose={closeDialog}>
          <a className="btn" href={data.url} target="_blank" rel="noreferrer">
            {t('review-live:openPull')}
          </a>
          <div className="editor">
            <ScreenshotCompare />
          </div>
          <details>
            <summary>{t('card:review.comment')}</summary>
            <p className="tiny">{t('card:review.limit')}</p>
            <label>
              {t('card:review.comment')}
              <textarea
                value={comment}
                onChange={(e) => {
                  setComment(e.target.value);
                  send.reset();
                }}
                maxLength={20_000}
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
          </details>
        </Dialog>
      )}
      {dialog?.type === 'accept' && (
        <Dialog
          workspace
          title={t(isPractice ? 'accept' : 'review-live:acceptMerge') + '?'}
          onClose={closeDialog}
        >
          <p>{confirmation}</p>
          {!isPractice && (
            <details className="tiny">
              <summary>
                {t('runs:pr.method')}: {t('runs:pr.methods.' + method)}
              </summary>
              <Select
                label={t('runs:pr.method')}
                disabled={pending}
                value={method}
                onChange={(e) => setMethod(e.target.value)}
              >
                {['squash', 'merge', 'rebase'].map((id) => (
                  <option key={id} value={id}>
                    {t('runs:pr.methods.' + id)}
                  </option>
                ))}
              </Select>
            </details>
          )}
          {accept.error && <Recovery error={accept.error} />}
          {merge.error && (
            <p role="alert" className="text-danger">
              {errorText(t, merge.error)}
            </p>
          )}
          {[accept.error, merge.error].some(
            (e) => e instanceof ApiRequestError && e.code === 'git.pr_changed',
          ) && (
            <button className="btn" onClick={refreshReview}>
              {t('review-live:refresh')}
            </button>
          )}
          <button
            className="btn primary"
            disabled={
              pending ||
              !canAccept ||
              !sameRevision(dialog.target, data) ||
              dialog.target.checks !== data.checks ||
              dialog.acceptance !== card.acceptance
            }
            onClick={() => {
              onDecisionStart();
              if (isPractice) accept.mutate(dialog);
              else merge.mutate(dialog);
            }}
          >
            {t(isPractice ? 'finish' : merge.isPending ? 'runs:pr.merging' : 'runs:pr.submit')}
          </button>
          {!isPractice && (
            <button
              className="btn"
              disabled={
                pending ||
                !canAccept ||
                !sameRevision(dialog.target, data) ||
                dialog.target.checks !== data.checks ||
                dialog.acceptance !== card.acceptance
              }
              onClick={() => {
                onDecisionStart();
                accept.mutate(dialog);
              }}
            >
              {t('review-live:cardOnly')}
            </button>
          )}
        </Dialog>
      )}
      {dialog?.type === 'revise' && (
        <Dialog workspace title={t('revise')} onClose={closeDialog}>
          <label>
            {t('brief', { agent })}
            <textarea
              data-autofocus
              maxLength={20_000}
              required
              value={feedback?.text ?? ''}
              onChange={(e) => setFeedback({ text: e.target.value, target: dialog.target })}
            />
          </label>
          {revise.error && <Recovery error={revise.error} />}
          {revise.error instanceof ApiRequestError && revise.error.code === 'git.pr_changed' && (
            <button className="btn" onClick={refreshReview}>
              {t('review-live:refresh')}
            </button>
          )}
          <button
            className="btn primary"
            disabled={
              pending ||
              !canRevise ||
              !feedback?.text.trim() ||
              !sameRevision(dialog.target, data) ||
              dialog.runId !== reviewedRun?.id
            }
            onClick={() => {
              const request = feedback?.text.trim();
              if (!request) return;
              onDecisionStart();
              revise.mutate({ ...dialog, request });
            }}
          >
            {isPractice ? t('review-practice:revise') : t('revise')}
          </button>
        </Dialog>
      )}
    </div>
  );
}
