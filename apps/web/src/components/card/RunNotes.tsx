/** Results of runs and reviews in the card view. Nothing here ticks off or changes by itself. */
import type { CardEvent, Run } from '@runlane/shared';
import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { MarkdownView } from '../MarkdownEditor.tsx';
import { runNotes } from './run-notes.ts';
import '../../styles/ticket.css';

/** Warnings that must be seen on every tab. */
export function RunWarnings({ events }: { events: CardEvent[] }) {
  const { t } = useTranslation('card');
  const { red, lost } = runNotes(events);
  return (
    <>
      {red && (
        <p role="status" className="tk-note danger">
          {t('notes.red.' + red)}
        </p>
      )}
      {lost && (
        <p role="status" className="tk-note warn">
          {t('notes.lost')} <Link to={'/runs/' + lost}>{t('comment.run')}</Link>
        </p>
      )}
    </>
  );
}

/** A successful code run that left nothing behind, so that nobody searches for it. */
export function NoChanges({ run }: { run: Pick<Run, 'status' | 'result'> | undefined }) {
  const { t } = useTranslation('card');
  if (run?.status !== 'succeeded' || !run.result?.no_changes) return null;
  return (
    <p role="status" className="tk-note warn">
      {t('notes.noChanges')}
    </p>
  );
}

export function RunResults({
  cardRef,
  events,
  acceptance,
  onTake,
}: {
  cardRef: string;
  events: CardEvent[];
  acceptance: string;
  /** Missing without the right to edit. */
  onTake?: (acceptance: string) => void;
}) {
  const { t } = useTranslation('card');
  const { findings, criteria, suggestion, pending } = runNotes(events);
  const suggest = useMutation({
    mutationFn: () =>
      api<{ run_id: string }>(`/cards/${cardRef}/criteria/suggest`, { method: 'POST' }),
  });
  const open = suggestion.filter((text) => !acceptance.includes(text));
  return (
    <>
      {criteria.length > 0 && (
        <section className="tk-results" aria-label={t('notes.criteria')}>
          <h3>{t('notes.criteria')}</h3>
          <ul>
            {criteria.map((c) => (
              <li key={c.index}>
                <b className={c.status}>{t('notes.status.' + c.status)}</b>
                <MarkdownView text={c.text} />
                {c.evidence && <MarkdownView text={c.evidence} />}
              </li>
            ))}
          </ul>
        </section>
      )}
      {onTake && (
        <section className="tk-results" aria-label={t('notes.suggestion')}>
          {open.length > 0 && (
            <>
              <h3>{t('notes.suggestion')}</h3>
              <MarkdownView text={open.map((text) => '- ' + text).join('\n')} />
              <Button
                variant="secondary"
                onClick={() =>
                  onTake(
                    [acceptance.trimEnd(), ...open.map((text) => '- [ ] ' + text)]
                      .filter(Boolean)
                      .join('\n'),
                  )
                }
              >
                {t('notes.take')}
              </Button>
            </>
          )}
          {suggest.data ? (
            <p role="status">
              {t('notes.requested')}{' '}
              <Link to={'/runs/' + suggest.data.run_id}>{t('notes.showSuggestRun')}</Link>
            </p>
          ) : (
            <>
              {pending && <p role="status">{t('notes.requested')}</p>}
              <Button
                variant="secondary"
                disabled={suggest.isPending}
                onClick={() => suggest.mutate()}
              >
                {t('notes.suggest')}
              </Button>
            </>
          )}
          {suggest.error && (
            <p role="alert" className="text-danger">
              {errorText(t, suggest.error)}
            </p>
          )}
        </section>
      )}
      {findings !== undefined && (
        <section className="tk-results" aria-label={t('notes.findings')}>
          <h3>{t('notes.findings')}</h3>
          {!findings?.length && <p>{t(findings ? 'notes.noFindings' : 'notes.unstructured')}</p>}
          <ul>
            {findings?.map((f, i) => (
              <li key={i}>
                <b className={f.severity}>{t('notes.severity.' + f.severity)}</b>{' '}
                <span>{f.title}</span>
                <code>{f.file + (f.line ? ':' + f.line : '')}</code>
                <MarkdownView text={f.detail} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
