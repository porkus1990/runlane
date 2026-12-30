import { useTranslation } from 'react-i18next';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { peopleQuery } from '../board/people.ts';
import type { TicketAutomation } from './api.ts';

export function DecisionGuide({
  projectId,
  decision,
}: {
  projectId: string;
  decision: NonNullable<TicketAutomation['decision']>;
}) {
  const { t } = useTranslation('orders');
  const people = useQuery(peopleQuery(projectId)).data?.people;
  const name =
    decision.responsible === 'owner'
      ? t('owner')
      : (people?.find((p) => 'user:' + p.id === decision.responsible)?.name ?? t('assignee'));
  return (
    <div className="flex flex-col gap-1 text-sm">
      <span>{t('assignedTo', { name })}</span>
      <p className="whitespace-pre-line">{decision.consequence || t('answerConsequence')}</p>
      {!!decision.options.length && (
        <ul className="list-disc pl-5">
          {decision.options.map((o, i) => (
            <li key={i}>{o}</li>
          ))}
        </ul>
      )}
      {decision.recommended && <p>{t('advice', { answer: decision.recommended })}</p>}
    </div>
  );
}

export function OrderEvidence({
  sources,
  slug,
}: {
  sources: NonNullable<TicketAutomation['sources']>;
  slug: string;
}) {
  const { t } = useTranslation('orders');
  const { feedback, evidence, classification } = sources;
  const proposal =
    classification &&
    (classification.criteria.length || classification.assumptions.length || classification.question)
      ? classification
      : null;
  if (!proposal && !evidence.length && !feedback) return null;
  return (
    <div className="mb-4 flex min-w-0 flex-col gap-2 rounded-panel border border-border p-4 text-sm [overflow-wrap:anywhere]">
      {proposal && (
        <>
          <strong>
            {t('assessment')} · {t('board:kind.' + proposal.kind, { defaultValue: proposal.kind })}
          </strong>
          <p>{proposal.goal === 'result' ? t('researchGoal') : t('goal.' + proposal.goal)}</p>
          {(['assumptions', 'criteria', 'capabilities'] as const).map(
            (k) =>
              proposal[k].length > 0 && (
                <div key={k}>
                  <h4 className="font-medium">{t(k)}</h4>
                  <ul className="list-disc pl-5">
                    {proposal[k].map((item, i) => (
                      <li key={i}>
                        {k === 'capabilities'
                          ? t('capability.' + item, { defaultValue: item })
                          : item}
                      </li>
                    ))}
                  </ul>
                </div>
              ),
          )}
          {proposal.question && (
            <p>
              {t('question')} · {proposal.question}
            </p>
          )}
        </>
      )}
      {!!evidence.length && (
        <div className="flex flex-wrap gap-2">
          <strong>{t('related')}</strong>
          {evidence.map((e) => (
            <Link
              className="underline"
              key={e.provider + e.ref}
              to={'/projects/' + slug + '/' + e.ref}
            >
              {e.provider} · {e.ref}
            </Link>
          ))}
        </div>
      )}
      {feedback && (
        <p className={feedback.state === 'uncertain' ? 'text-danger' : 'text-muted'}>
          {feedback.provider} · {t('feedback.' + feedback.state)}
        </p>
      )}
    </div>
  );
}
