/** Live view of one run (PLAN 11.4). */
import { useRunnerName, useSystemText } from '../components/system-text.tsx';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { NoChanges } from '../components/card/RunNotes.tsx';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { lazy, Suspense, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { isFinalStatus } from '@runlane/shared';
import { RunChanges } from '../components/diff/RunChanges.tsx';
import { Glyph } from '../components/Glyph.tsx';
import { Panel } from '../components/Panel.tsx';
import { RunActions } from '../components/run/RunActions.tsx';
import { RunHints } from '../components/run/RunHints.tsx';
import { MissingWork, RunFacts, RunResult } from '../components/run/RunDetails.tsx';
import { StatusBadge } from '../components/run/StatusBadge.tsx';
import { Timeline } from '../components/run/Timeline.tsx';
import { errorText } from '../lib/api.ts';
import { formatDateTime } from '../i18n/format.ts';
import { resolvePermissions } from '../lib/permissions.ts';
import { runnersQuery, runQuery, useAutomation, useLiveRuns } from '../runs/api.ts';
import { useRunEvents } from '../runs/stream.ts';
import { buildTimeline, terminalHint } from '../runs/timeline.ts';
import '../styles/operations.css';

// xterm.js only loads for runs that have a web terminal.
const WebTerminal = lazy(() => import('../components/run/WebTerminal.tsx'));

function RunView({ id }: { id: string }) {
  const { t } = useTranslation('runs');
  const translate = useSystemText();
  const runnerName = useRunnerName();
  const navigate = useNavigate();
  const client = useQueryClient();
  const detail = useQuery(runQuery(id));
  // Unknown rights (still loading, field missing) allow nothing.
  const { admin, edit } = resolvePermissions(detail.data?.permissions);
  const runners = useQuery({ ...runnersQuery, enabled: admin });
  const automation = useAutomation(admin);
  const { events, live } = useRunEvents(id);
  useLiveRuns();

  // The result is stored with the last status; make sure it is loaded once the stream has ended.
  useEffect(() => {
    if (!live) void client.invalidateQueries({ queryKey: runQuery(id).queryKey });
  }, [client, id, live]);

  const items = useMemo(() => buildTimeline(events), [events]);
  const terminal = terminalHint(items);

  if (detail.error) {
    return (
      <p role="alert" className="text-danger">
        {errorText(t, detail.error)}
      </p>
    );
  }
  if (!detail.data)
    return (
      <p role="status" className="text-muted">
        {t('common:loading')}
      </p>
    );
  const { run, card, knowledge, context_stale } = detail.data;
  const slug = card.ref.replace(/-\d+$/, '').toLowerCase();
  const question = items.findLast((i) => i.kind === 'message' && i.role === 'assistant');
  const reason = run.exit_reason && run.status !== 'cancelled' ? run.exit_reason : null;

  return (
    <div className="ops-page run-page">
      <header className="flex flex-col items-start gap-3">
        <Link
          to={`/tasks/${slug}/${card.ref}`}
          search={{ edit: true }}
          className="mb-2 inline-flex items-center gap-2 text-[13px] text-muted hover:underline"
        >
          <Glyph name="ArrowLeft" size={16} />
          {t('view.back', { ref: card.ref })}
        </Link>
        <p role="status" className="run-status flex flex-wrap items-center gap-3">
          <StatusBadge status={run.status} reason={run.exit_reason} />
          {reason && (
            <span className="text-sm break-all text-muted">
              {translate(
                items
                  .flatMap((i) => (i.kind === 'status' && i.reason === reason ? i.system : []))
                  .at(-1),
              )?.text ?? t(`reason.${reason}`, { defaultValue: reason })}
            </span>
          )}
        </p>
        <h1 className="ops-title">
          {t('view.title', { attempt: run.attempt, title: card.title })}
        </h1>
        {run.status === 'queued' && automation.data?.paused && (
          <p className="text-sm text-warning">{t('paused')}</p>
        )}
        {run.status === 'queued' && automation.data?.budget_exhausted && (
          <p className="text-sm text-warning">{t('budgetExhausted')}</p>
        )}
        {run.status === 'queued' && run.not_before && Date.parse(run.not_before) > Date.now() && (
          <p className="text-sm text-muted">
            {t('retryAt', { time: formatDateTime(run.not_before) })}
          </p>
        )}
        <NoChanges run={run} />
      </header>

      <MissingWork run={run} />
      {run.status === 'needs_input' && (
        <Panel className="run-attention flex flex-col gap-3">
          <h2 className="ops-heading">
            <Glyph name="MessageCircleQuestion" />
            {t('answer.title')}
          </h2>
          {question?.kind === 'message' && <p className="break-words">{question.text}</p>}
          {edit && <RunActions run={run} />}
        </Panel>
      )}
      {run.status === 'awaiting_approval' && (
        <Panel className="run-attention flex flex-wrap items-center justify-between gap-3">
          <p>{t('approvalHint')}</p>
          <Link className="ops-link" to="/approvals">
            {t('approvals:nav')}
            <Glyph name="ArrowRight" size={15} />
          </Link>
        </Panel>
      )}
      {edit && run.status !== 'needs_input' && (
        <RunActions run={run} onStarted={(next) => void navigate({ to: `/runs/${next.id}` })} />
      )}
      <RunHints
        run={run}
        edit={edit}
        taskPath={`/tasks/${slug}/${card.ref}`}
        onStarted={(next) => void navigate({ to: `/runs/${next.id}` })}
      />
      {admin && terminal?.web && !isFinalStatus(run.status) && (
        <Suspense fallback={<p className="text-muted">{t('common:loading')}</p>}>
          <WebTerminal runId={run.id} />
        </Suspense>
      )}
      {admin && terminal && !terminal.web && !isFinalStatus(run.status) && (
        <Panel className="flex flex-col gap-2">
          <h2 className="ops-heading">
            <Glyph name="SquareTerminal" />
            {t('terminal.title')}
          </h2>
          <p className="text-sm break-words">{terminal.place}</p>
          {terminal.command && (
            <>
              <p className="text-sm text-muted">{t('terminal.command')}</p>
              <code className="rounded-control bg-bg p-3 text-xs break-all select-all">
                {terminal.command}
              </code>
            </>
          )}
        </Panel>
      )}

      <Panel className="flex flex-col gap-5">
        <RunFacts
          run={run}
          runner={runnerName(runners.data?.find((r) => r.id === run.runner_id))}
        />
        <RunResult run={run} />
        {!!knowledge?.length && (
          <section>
            <h2 className="ops-heading mb-3">
              <Glyph name="BookOpen" />
              {t('planning:runSources')}
            </h2>
            <ul>
              {knowledge.map((ref) => (
                <li className="break-all" key={ref.entry_id}>
                  {ref.entry_id} · v{ref.version}
                </li>
              ))}
            </ul>
          </section>
        )}
        {context_stale && <p role="status">{t('planning:errors.knowledge_stale')}</p>}
      </Panel>

      {run.branch && isFinalStatus(run.status) && (
        <Panel className="min-w-0">
          <RunChanges
            runId={run.id}
            status={run.status}
            canComment={edit}
            onStarted={(next) => void navigate({ to: `/runs/${next.id}` })}
          />
        </Panel>
      )}

      <Panel className="flex flex-col gap-4">
        <h2 className="ops-heading">
          <Glyph name="History" />
          {t('events.title')}
        </h2>
        {items.length === 0 && <p className="text-sm text-muted">{t('events.empty')}</p>}
        {items.length > 0 && (
          <div className="text-[13px]">
            <p className="text-muted">
              {t('control.summary', {
                messages: items.filter((i) => i.kind === 'message').length,
                tools: items.filter((i) => i.kind === 'tool').length,
                errors: items.filter((i) => i.kind === 'tool' && i.result?.isError).length,
              })}
            </p>
            {question?.kind === 'message' && run.status === 'running' && (
              <p className="mt-2 line-clamp-3 break-words">{question.text}</p>
            )}
          </div>
        )}
        <Timeline items={items} />
      </Panel>

      <details className="group">
        <summary className="flex min-h-11 cursor-pointer items-center gap-2 font-medium">
          <Glyph name="FileText" size={16} />
          {t('view.prompt')}
          <span className="group-open:rotate-180">
            <Glyph name="ChevronDown" size={16} />
          </span>
        </summary>
        <pre className="overflow-auto rounded-control bg-bg p-3 text-xs break-words whitespace-pre-wrap">
          {run.prompt}
        </pre>
      </details>
    </div>
  );
}

export default function RunPage() {
  const { id } = useParams({ strict: false }) as { id: string };
  return <RunView key={id} id={id} />;
}
