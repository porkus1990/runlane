/** Figures and result of a run: cost, tokens, tests, pull request, changed files. */
import type { Run } from '@werkbank/shared';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { formatCost, formatDuration, formatNumber, totalTokens } from '../../runs/format.ts';
import { formatTime } from '../card/actor.ts';
import { MarkdownView } from '../MarkdownEditor.tsx';

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="break-words">{children}</dd>
    </div>
  );
}

export function RunFacts({ run, runner }: { run: Run; runner: string | undefined }) {
  const { t } = useTranslation('runs');
  const usage = run.usage;
  const tokens = usage ? totalTokens(usage) : 0;
  const duration =
    usage?.duration_ms ??
    (run.started_at && run.finished_at
      ? Date.parse(run.finished_at) - Date.parse(run.started_at)
      : null);
  return (
    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
      <Fact label={t('facts.cost')}>{formatCost(usage?.cost_usd)}</Fact>
      <Fact label={t('facts.tokens')}>
        {tokens ? formatNumber(tokens) : '–'}
        {tokens > 0 && (
          <span className="block text-xs text-muted">
            {t('facts.tokenSplit', {
              input: formatNumber(usage!.input_tokens ?? 0),
              output: formatNumber(usage!.output_tokens ?? 0),
            })}
          </span>
        )}
      </Fact>
      <Fact label={t('facts.started')}>{run.started_at ? formatTime(run.started_at) : '–'}</Fact>
      <Fact label={t('facts.duration')}>{duration === null ? '–' : formatDuration(duration)}</Fact>
      <Fact label={t('facts.executor')}>{run.executor}</Fact>
      <Fact label={t('facts.model')}>{run.model ?? t('facts.auto')}</Fact>
      <Fact label={t('facts.runner')}>{runner ?? '–'}</Fact>
      <Fact label={t('facts.branch')}>
        <span className="font-mono text-xs break-all">{run.branch ?? '–'}</span>
      </Fact>
    </dl>
  );
}

export function RunResult({ run }: { run: Run }) {
  const { t } = useTranslation('runs');
  const result = run.result;
  if (!result) return null;
  const { tests, files_changed: files, open_points: open, pr_url: pr } = result;
  return (
    <section aria-label={t('result.title')} className="flex flex-col gap-3">
      <h2 className="font-semibold">{t('result.title')}</h2>
      {result.completed === false && (
        <p className="text-warning">
          {t('result.notCompleted', { missing: result.missing ?? '' })}
        </p>
      )}
      {result.summary && <MarkdownView text={result.summary} />}
      {pr && /^https?:\/\//.test(pr) && (
        <a href={pr} target="_blank" rel="noreferrer" className="break-all text-accent underline">
          {t('result.pr')}
        </a>
      )}
      {tests && (
        <details className="rounded-control border border-border">
          <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2 px-3">
            <span className={tests.passed ? 'text-success' : 'text-danger'}>
              {t(tests.passed ? 'result.testsPassed' : 'result.testsFailed')}
            </span>
            <code className="text-xs break-all">{tests.command}</code>
          </summary>
          {tests.output && (
            <pre className="max-h-72 overflow-auto px-3 pb-3 text-xs whitespace-pre-wrap">
              {tests.output}
            </pre>
          )}
        </details>
      )}
      {!!files?.length && (
        <details open={files.length <= 10}>
          <summary className="flex min-h-11 cursor-pointer items-center font-medium">
            {t('result.files', { count: files.length })}
          </summary>
          <ul className="font-mono text-xs break-all">
            {files.map((file) => (
              <li key={file}>{file}</li>
            ))}
          </ul>
        </details>
      )}
      {!!open?.length && (
        <div>
          <h3 className="font-medium">{t('result.open')}</h3>
          <ul className="list-disc pl-5">
            {open.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
