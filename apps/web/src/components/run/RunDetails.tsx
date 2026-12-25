/** Figures and result of a run: cost, tokens, tests, pull request, changed files. */
import { useResultText } from '../system-text.tsx';
import type { Run } from '@runlane/shared';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  formatCost,
  formatDuration,
  formatNumber,
  isUnfinished,
  totalTokens,
} from '../../runs/format.ts';
import { formatTime } from '../card/actor.ts';
import { Glyph } from '../Glyph.tsx';
import { MarkdownView } from '../MarkdownEditor.tsx';

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt>{label}</dt>
      <dd>{children}</dd>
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
    <dl className="ops-facts">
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
      <Fact label={t('facts.executor')}>
        <span title={run.executor}>
          {run.executor === 'codex-cli'
            ? 'Codex'
            : t('card:agent.names.' + run.executor, { defaultValue: run.executor })}
        </span>
      </Fact>
      <Fact label={t('facts.model')}>{run.model ?? t('facts.auto')}</Fact>
      <Fact label={t('facts.runner')}>{runner ?? '–'}</Fact>
      <Fact label={t('facts.branch')}>
        <span className="font-mono text-xs break-all">{run.branch ?? '–'}</span>
      </Fact>
    </dl>
  );
}

/** What is still open after a run whose agent did not finish the task. */
export function MissingWork({ run }: { run: Omit<Run, 'prompt'> }) {
  const { t } = useTranslation('runs');
  if (!isUnfinished(run)) return null;
  return (
    <section
      aria-label={t('result.missing')}
      className="flex min-w-0 flex-col gap-2 rounded-control border border-warning p-3"
    >
      <h3 className="flex items-center gap-2 font-medium text-warning">
        <Glyph name="ListChecks" size={16} />
        {t('result.missing')}
      </h3>
      <MarkdownView text={run.result?.missing || t('result.missingUnknown')} />
    </section>
  );
}

export function RunResult({ run }: { run: Run }) {
  const { t } = useTranslation('runs');
  const result = run.result;
  const words = useResultText();
  if (!result) return null;
  const { tests, files_changed: files, open_points: open, pr_url: pr } = result;
  return (
    <section
      aria-label={t('result.title')}
      className="flex flex-col gap-3 border-t border-border pt-5"
    >
      <h2 className="ops-heading">
        <Glyph name="ListChecks" />
        {t('result.title')}
      </h2>
      {result.summary && <MarkdownView text={words(result, result.summary)} />}
      {pr && /^https?:\/\//.test(pr) && (
        <a href={pr} target="_blank" rel="noreferrer" className="ops-link self-start">
          <Glyph name="GitPullRequest" size={16} />
          {t('result.pr')}
          <Glyph name="ExternalLink" size={15} />
        </a>
      )}
      {tests && (
        <details className="group rounded-control border border-border">
          <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2 px-3">
            <span className={tests.passed ? 'text-success' : 'text-danger'}>
              {t(tests.passed ? 'result.testsPassed' : 'result.testsFailed')}
            </span>
            <code className="text-xs break-all">{tests.command}</code>
            <span className="ml-auto group-open:rotate-180">
              <Glyph name="ChevronDown" size={16} />
            </span>
          </summary>
          {tests.output && (
            <pre className="max-h-72 overflow-auto px-3 pb-3 text-xs whitespace-pre-wrap">
              {tests.output}
            </pre>
          )}
        </details>
      )}
      {!!files?.length && (
        <details className="group" open={files.length <= 10}>
          <summary className="flex min-h-11 cursor-pointer items-center gap-2 font-medium">
            <Glyph name="FileCode2" size={16} />
            {t('result.files', { count: files.length })}
            <span className="group-open:rotate-180">
              <Glyph name="ChevronDown" size={16} />
            </span>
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
              <li key={words(result, point)}>{point}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
