/** Live view of one run (PLAN 11.4). */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { lazy, Suspense, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { isFinalStatus } from '@werkbank/shared';
import { Panel } from '../components/Panel.tsx';
import { RunActions } from '../components/run/RunActions.tsx';
import { RunFacts, RunResult } from '../components/run/RunDetails.tsx';
import { StatusBadge } from '../components/run/StatusBadge.tsx';
import { Timeline } from '../components/run/Timeline.tsx';
import { errorText } from '../lib/api.ts';
import { runnersQuery, runQuery, useAutomation, useLiveRuns } from '../runs/api.ts';
import { useRunEvents } from '../runs/stream.ts';
import { buildTimeline, terminalHint } from '../runs/timeline.ts';

// xterm.js only loads for runs that have a web terminal.
const WebTerminal = lazy(() => import('../components/run/WebTerminal.tsx'));

function RunView({ id }: { id: string }) {
  const { t } = useTranslation('runs');
  const navigate = useNavigate();
  const client = useQueryClient();
  const detail = useQuery(runQuery(id));
  const admin = detail.data !== undefined && !detail.data.permissions;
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
  if (!detail.data) return <p className="text-muted">{t('common:loading')}</p>;
  const edit = detail.data.permissions?.edit ?? true;
  const { run, card, knowledge, context_stale } = detail.data;
  const slug = card.ref.replace(/-\d+$/, '').toLowerCase();
  const question = items.findLast((i) => i.kind === 'message' && i.role === 'assistant');
  const reason = run.exit_reason && run.status !== 'cancelled' ? run.exit_reason : null;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <Link
        to={`/tasks/${slug}/${card.ref}`}
        search={{ edit: true }}
        className="self-start text-muted hover:underline"
      >
        {t('view.back', { ref: card.ref })}
      </Link>
      <div>
        <h1 className="text-2xl font-semibold break-words">
          {t('view.title', { attempt: run.attempt, title: card.title })}
        </h1>
        <p role="status" className="flex flex-wrap items-center gap-x-3">
          <StatusBadge status={run.status} />
          {reason && (
            <span className="text-sm break-all text-muted">
              {t(`reason.${reason}`, { defaultValue: reason })}
            </span>
          )}
        </p>
        {run.status === 'queued' && automation.data?.paused && (
          <p className="text-sm text-warning">{t('paused')}</p>
        )}
        {run.status === 'queued' && automation.data?.budget_exhausted && (
          <p className="text-sm text-warning">{t('budgetExhausted')}</p>
        )}
      </div>

      {run.status === 'needs_input' && (
        <Panel className="flex flex-col gap-2 !border-warning">
          <h2 className="font-semibold">{t('answer.title')}</h2>
          {question?.kind === 'message' && <p className="break-words">{question.text}</p>}
          {edit && <RunActions run={run} />}
        </Panel>
      )}
      {run.status === 'awaiting_approval' && (
        <Panel className="!border-warning">
          <p>{t('approvalHint')}</p>
        </Panel>
      )}
      {edit && run.status !== 'needs_input' && (
        <RunActions run={run} onStarted={(next) => void navigate({ to: `/runs/${next.id}` })} />
      )}
      {admin && terminal?.web && !isFinalStatus(run.status) && (
        <Suspense fallback={<p className="text-muted">{t('common:loading')}</p>}>
          <WebTerminal runId={run.id} />
        </Suspense>
      )}
      {admin && terminal && !terminal.web && !isFinalStatus(run.status) && (
        <Panel className="flex flex-col gap-1">
          <h2 className="font-semibold">{t('terminal.title')}</h2>
          <p className="text-sm break-words">{terminal.place}</p>
          {terminal.command && (
            <>
              <p className="text-sm text-muted">{t('terminal.command')}</p>
              <code className="rounded-control bg-surface-2 p-2 text-xs break-all select-all">
                {terminal.command}
              </code>
            </>
          )}
        </Panel>
      )}

      <Panel className="flex flex-col gap-4">
        <RunFacts run={run} runner={runners.data?.find((r) => r.id === run.runner_id)?.name} />
        <RunResult run={run} />
        {!!knowledge?.length && (
          <section>
            <h2 className="font-semibold">{t('planning:runSources')}</h2>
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

      <section className="flex flex-col gap-2">
        <h2 className="font-semibold">{t('events.title')}</h2>
        {items.length === 0 && <p className="text-sm text-muted">{t('events.empty')}</p>}
        {items.length > 0 && (
          <div className="rounded-control border border-border bg-surface p-3 text-sm">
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
      </section>

      <details>
        <summary className="flex min-h-11 cursor-pointer items-center font-medium">
          {t('view.prompt')}
        </summary>
        <pre className="overflow-auto rounded-control bg-surface-2 p-3 text-xs break-words whitespace-pre-wrap">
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
