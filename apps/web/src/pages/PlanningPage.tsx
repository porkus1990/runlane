import { policyExpired, activeOrder, policyQuery, refreshOrders } from '../automation/api.ts';
import { intentLabel } from '../automation/reasons.ts';
import { useConfirm } from '../components/Confirmation.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearch } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PlanDraft, PlanRevision, ProjectPlan } from '@runlane/shared';
import { cardQuery } from '../board/api.ts';
import { Button } from '../components/Button.tsx';
import { Glyph } from '../components/Glyph.tsx';
import { Panel } from '../components/Panel.tsx';
import { ProjectToolHeading } from '../planning/ProjectToolHeading.tsx';
import { api, errorText } from '../lib/api.ts';
import { formatDateTime } from '../i18n/format.ts';
import {
  type KnowledgeResponse,
  type PlanResponse,
  type PlansResponse,
  planPath,
  projectPath,
  usePlanningAction,
} from '../planning/api.ts';
import { PlanEditor } from '../planning/PlanEditor.tsx';
import { workspaceQuery } from '../board/workspace.ts';
import { StateBadge, StateSentence } from '../automation/state/StateView.tsx';
import { HandoffForm } from '../planning/HandoffForm.tsx';

export default function PlanningPage() {
  const { t } = useTranslation('planning');
  const slug = useParams({ strict: false }).slug as string;
  const source = useSearch({ strict: false })['source'];
  const sourceId = typeof source === 'string' ? source : '';
  const path = projectPath(slug);
  const requested = useSearch({ strict: false })['plan'];
  const [selected, select] = useState(typeof requested === 'string' ? requested : '');
  const [revision, setRevision] = useState<number>();
  const [editing, edit] = useState(false);
  const [imported, setImported] = useState<PlanDraft>();
  const [runnerIds, setRunnerIds] = useState<Record<string, string>>({});
  const plans = useQuery({
    queryKey: ['planning', slug, 'plans'],
    queryFn: ({ signal }) => api<PlansResponse>(path + '/plans', { signal }),
  });
  const selectedPlan = plans.data?.plans.find((plan) => plan.id === selected);
  const planId =
    selected === 'new'
      ? ''
      : (selectedPlan?.id ??
        plans.data?.plans.find((plan) => sourceId && plan.source_card_id === sourceId)?.id ??
        '');
  const sourceCard = useQuery({ ...cardQuery(sourceId), enabled: !!sourceId });
  const detail = useQuery({
    queryKey: ['planning', slug, planId, revision],
    enabled: !!planId,
    queryFn: ({ signal }) =>
      api<PlanResponse>(planPath(planId) + (revision ? '?revision=' + revision : ''), { signal }),
    refetchInterval: (query) => (query.state.data?.plan.state === 'started' ? 5000 : false),
  });
  const previous = useQuery({
    queryKey: ['planning', slug, planId, (detail.data?.revision.revision ?? 0) - 1],
    enabled: !!detail.data && detail.data.revision.revision > 1,
    queryFn: ({ signal }) =>
      api<PlanResponse>(planPath(planId) + '?revision=' + (detail.data!.revision.revision - 1), {
        signal,
      }),
  });
  const knowledge = useQuery({
    queryKey: ['planning', slug, 'knowledge'],
    queryFn: ({ signal }) => api<KnowledgeResponse>(path + '/knowledge', { signal }),
  });
  const save = usePlanningAction<{ plan: ProjectPlan; revision: PlanRevision }>(slug, (data) => {
    select(data.plan.id);
    setRevision(undefined);
    edit(false);
  });
  const policy = usePlanningAction(slug);
  const decision = usePlanningAction(slug);
  const dispatch = usePlanningAction(slug);
  const readResult = useMutation({
    mutationFn: (body: { run_id: string; requirements: string[] }) =>
      api<{ draft: PlanDraft }>(path + '/plan-output', { method: 'POST', body }),
    onSuccess: ({ draft }) => {
      setImported(draft);
      select('new');
      edit(true);
    },
  });
  const current = detail.data?.revision.revision === detail.data?.plan.current_revision;
  const plan = detail.data?.plan;
  const view = detail.data;
  const known = knowledge.data;
  const control = plans.data?.permissions;
  const client = useQueryClient();
  const confirm = useConfirm();
  const policyView = useQuery({
    ...policyQuery(
      plan?.project_id ?? '',
      !!control?.manage && current && plan?.state === 'started',
    ),
    refetchInterval: 10000,
  });
  const automation = policyView.data;
  const commission = usePlanningAction<{ count: number }>(slug, () => void refreshOrders(client));
  const orderPath = planId && planPath(planId) + '/automation';
  const submitted = commission.variables?.path === orderPath;
  const orders = new Map(automation?.intents.map((i) => [i.card_id, i]));
  const states = useQuery({ ...workspaceQuery, enabled: !!view?.cards.length }).data?.byId;
  const commissioned = view?.cards.some((c) => activeOrder(orders.get(c.card_id)));
  const estimate = view?.preview.estimate;
  const cost = (min: number | null, max: number | null) =>
    min === null || max === null
      ? t('unknown')
      : [min, max]
          .map((value) =>
            new Intl.NumberFormat(t('locale'), {
              style: 'currency',
              currency: 'USD',
              maximumFractionDigits: 6,
            }).format(value / 1e6),
          )
          .join(' – ');
  const decide = (action: 'approve' | 'start') => {
    if (!view?.preview.digest) return;
    decision.mutate({
      path: planPath(view.plan.id) + '/' + action,
      body: { revision: view.revision.revision, digest: view.preview.digest },
    });
  };
  const submit = (draft: PlanDraft) =>
    save.mutate({
      path: plan && current ? planPath(plan.id) + '/revisions' : path + '/plans',
      body:
        plan && current
          ? { base_revision: plan.current_revision, draft }
          : { source_card_id: sourceId || null, draft },
    });

  return (
    <div className="project-tool project-planning">
      <ProjectToolHeading path={path} page="planning">
        {control?.edit && !editing && (
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                setImported(undefined);
                select('new');
                setRevision(undefined);
                edit(true);
              }}
            >
              <Glyph name="Plus" size={16} /> {t('createPlan')}
            </Button>
            {plan && current && plan.state !== 'started' && (
              <Button variant="secondary" onClick={() => edit(true)}>
                <Glyph name="Pencil" size={16} /> {t('revise')}
              </Button>
            )}
          </div>
        )}
      </ProjectToolHeading>
      {plans.isPending && <p role="status">{t('common:loading')}</p>}
      {plans.error && (
        <p role="alert">
          {errorText(t, plans.error)}{' '}
          <Button variant="secondary" onClick={() => void plans.refetch()}>
            {t('retry')}
          </Button>
        </p>
      )}
      {control && (
        <Panel className="plan-selection">
          {control.manage && (
            <label className="plan-policy flex items-center gap-2">
              <input
                type="checkbox"
                checked={plans.data!.enabled}
                disabled={policy.isPending}
                onChange={(event) =>
                  policy.mutate({
                    path: path + '/plan-start-policy',
                    method: 'PUT',
                    body: { enabled: event.target.checked },
                  })
                }
              />
              {t('startPolicy')}
            </label>
          )}
          {plans.data!.plans.length > 0 ? (
            <label className="grid gap-1">
              {t('plan')}
              <select
                value={planId}
                onChange={(event) => {
                  select(event.target.value);
                  setRevision(undefined);
                  edit(false);
                }}
              >
                <option value="">{t('selectPlan')}</option>
                {plans.data!.plans.map((item) => (
                  <option key={item.id} value={item.id}>
                    {formatDateTime(item.created_at)} · {item.id.slice(-6)} ·{' '}
                    {t('state.' + item.state)}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="project-tool-empty">
              <Glyph name="ListChecks" size={23} />
              {t('emptyPlans')}
            </p>
          )}
          {control.edit && !editing && (
            <details>
              <summary>{t('importPlan')}</summary>
              <p>{t('importInstructions')}</p>
              <a
                className="project-tool-link"
                href={'/api' + path + '/plan-output'}
                target="_blank"
                rel="noreferrer"
              >
                {t('planningSchema')} <Glyph name="ArrowUpRight" size={15} />
              </a>
              <form
                className="grid gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const data = new FormData(event.currentTarget);
                  readResult.mutate({
                    run_id: String(data.get('run')).trim(),
                    requirements: String(data.get('requirements'))
                      .split('\n')
                      .map((line) => line.trim())
                      .filter(Boolean),
                  });
                }}
              >
                <label className="grid gap-1">
                  {t('planningRunId')}
                  <input name="run" required />
                </label>
                <label className="grid gap-1">
                  {t('requirementsInput')}
                  <textarea name="requirements" required />
                </label>
                <Button
                  type="submit"
                  variant="secondary"
                  className="justify-self-start"
                  disabled={readResult.isPending}
                >
                  {t('readPlanningResult')}
                </Button>
              </form>
              {readResult.error && <p role="alert">{errorText(t, readResult.error)}</p>}
            </details>
          )}
        </Panel>
      )}
      {editing && control?.edit && (
        <PlanEditor
          key={selected + ':' + (plan && current ? plan.current_revision : 0)}
          title={t(selected === 'new' ? 'createPlan' : 'revise')}
          initial={selected === 'new' ? imported : view?.revision.draft}
          request={sourceCard.data?.card.body}
          options={
            known?.entries.filter(
              (entry) =>
                known.active.some(
                  (ref) => ref.entry_id === entry.entry_id && ref.version === entry.version,
                ) &&
                entry.content.visibility === 'project' &&
                !entry.content.mandatory,
            ) ?? []
          }
          saving={save.isPending}
          close={() => {
            edit(false);
            if (selected === 'new') select('');
          }}
          submit={(draft) =>
            selected === 'new'
              ? save.mutate({
                  path: path + '/plans',
                  body: { source_card_id: sourceId || null, draft },
                })
              : submit(draft)
          }
        />
      )}
      {(save.isSuccess || decision.isSuccess || policy.isSuccess || dispatch.isSuccess) && (
        <p role="status">{t('saved')}</p>
      )}
      {dispatch.isPaused && <p role="status">{t('handoff.offline')}</p>}
      {(save.error ||
        policy.error ||
        decision.error ||
        dispatch.error ||
        detail.error ||
        knowledge.error) && (
        <p role="alert">
          {errorText(
            t,
            save.error ??
              policy.error ??
              decision.error ??
              dispatch.error ??
              detail.error ??
              knowledge.error,
          )}
          <Button
            variant="secondary"
            onClick={() =>
              void Promise.all([plans.refetch(), detail.refetch(), knowledge.refetch()])
            }
          >
            {t('retry')}
          </Button>
        </p>
      )}
      {!editing && view && estimate && (
        <>
          <Panel className="grid gap-3">
            <h2 className="project-tool-title">
              <Glyph name="FileText" size={20} />
              {t('plan')}
              <span className="project-tool-badge">{t('state.' + view.plan.state)}</span>
            </h2>
            <label className="grid gap-1">
              {t('revision')}
              <select
                value={view.revision.revision}
                onChange={(event) => setRevision(Number(event.target.value))}
              >
                {view.history.map((item) => (
                  <option key={item.revision} value={item.revision}>
                    v{item.revision} · {formatDateTime(item.created_at)}
                  </option>
                ))}
              </select>
            </label>
            <p className="project-tool-copy whitespace-pre-wrap break-words">
              {view.revision.draft.request}
            </p>
            {previous.data && (
              <RevisionChanges before={previous.data.revision} after={view.revision} />
            )}
            <div className="plan-estimate">
              <p>
                {t('timeRange', {
                  critical: estimate.critical_minutes,
                  effort: estimate.work_minutes,
                })}
              </p>
              {estimate.parallel_lower_bound !== null && (
                <p>
                  {t('capacityTime', {
                    parallel: view.revision.draft.parallelism,
                    time: estimate.parallel_lower_bound,
                  })}
                </p>
              )}
              <p>
                {t('estimate')} · {cost(estimate.min_micros, estimate.max_micros)}
              </p>
              {view.revision.price_version.length > 0 && (
                <p className="break-words">
                  {t('priceVersions')} · {view.revision.price_version.join(', ')}
                </p>
              )}
              <ul className="plan-phases">
                {estimate.phase_costs.map((phase) => (
                  <li key={phase.phase}>
                    {t('phase.' + phase.phase)} · {cost(phase.min_micros, phase.max_micros)}
                  </li>
                ))}
              </ul>
            </div>
            {view.preview.blocked && <p role="status">{t('errors.' + view.preview.blocked)}</p>}
            {view.revision.approved_by && <p>{t('approvedVersion')}</p>}
            {current &&
              plan?.state === 'started' &&
              control?.manage &&
              view.revision.approved_by &&
              automation?.can_manage &&
              ['pr', 'auto'].includes(automation.policy.mode) && (
                <div className="flex flex-col items-start gap-2">
                  {submitted && commission.data && (
                    <p role="status">
                      {t('orders:planAssigned', { count: commission.data.count })}
                    </p>
                  )}
                  {submitted && commission.error && (
                    <p role="alert" className="text-danger">
                      {errorText(t, commission.error)}
                    </p>
                  )}
                  {!commissioned && !(submitted && commission.data) && (
                    <>
                      <p className="text-sm text-muted">{t('orders:planHint')}</p>
                      <Button
                        disabled={
                          commission.isPending ||
                          dispatch.isPending ||
                          view.paused ||
                          automation.policy.paused ||
                          policyExpired(automation.policy) ||
                          !view.cards.length ||
                          !!policyView.error
                        }
                        onClick={async () => {
                          if (
                            !(await confirm({
                              message: t('orders:planConfirm', {
                                count: view.cards.length,
                                revision: view.revision.revision,
                              }),
                              confirmLabel: t('orders:planStart'),
                              destructive: false,
                            }))
                          )
                            return;
                          commission.mutate({
                            path: orderPath,
                            body: {
                              revision: view.revision.revision,
                              policy_version: automation.policy.version,
                            },
                          });
                        }}
                      >
                        {t('orders:planStart')}
                      </Button>
                    </>
                  )}
                </div>
              )}
            {current && plan?.state === 'started' && control?.manage && (
              <Button
                className="justify-self-start"
                variant="secondary"
                disabled={dispatch.isPending}
                onClick={() =>
                  dispatch.mutate({
                    path: planPath(plan.id) + '/pause',
                    body: { revision: plan.current_revision, paused: !view.paused },
                  })
                }
              >
                {t(view.paused ? 'resumeDispatch' : 'pauseDispatch')}
              </Button>
            )}
            {control?.manage && current && plan?.state !== 'started' && view.preview.digest && (
              <div className="flex flex-wrap gap-2">
                {view.revision.approval_digest !== view.preview.digest ? (
                  <Button
                    variant="secondary"
                    onClick={() => decide('approve')}
                    disabled={decision.isPending}
                  >
                    {t('approve')}
                  </Button>
                ) : (
                  <Button
                    onClick={() => decide('start')}
                    disabled={decision.isPending || !plans.data?.enabled}
                  >
                    {t('start')}
                  </Button>
                )}
              </div>
            )}
          </Panel>
          {view.revision.draft.requirements.length > 0 && (
            <Panel>
              <h2>{t('field.requirements')}</h2>
              <ul>
                {view.revision.draft.requirements.map((requirement) => (
                  <li key={requirement.requirement}>
                    {requirement.requirement} · {requirement.steps.join(', ')}{' '}
                    {requirement.question}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          {view.revision.draft.risks.length > 0 && (
            <Panel>
              <h2>{t('risks')}</h2>
              <ul>
                {view.revision.draft.risks.map((risk, i) => (
                  <li key={i}>{risk}</li>
                ))}
              </ul>
            </Panel>
          )}
          {view.revision.draft.questions.length > 0 && (
            <Panel>
              <h2>{t('questions')}</h2>
              <ul>
                {view.revision.draft.questions.map((question, i) => (
                  <li key={i}>{question}</li>
                ))}
              </ul>
            </Panel>
          )}
          {view.preview.source && (
            <Panel className="grid gap-2 break-words">
              <h2>{t('sourceCard')}</h2>
              <Link to={path + '/' + view.preview.source.id}>{view.preview.source.title}</Link>
              {view.preview.source.body && (
                <p className="whitespace-pre-wrap">{view.preview.source.body}</p>
              )}
              {view.preview.source.acceptance && (
                <section>
                  <h3>{t('field.criteria')}</h3>
                  <p className="whitespace-pre-wrap">{view.preview.source.acceptance}</p>
                </section>
              )}
            </Panel>
          )}
          {view.revision.resolved_refs.length > 0 && (
            <Panel>
              <h2>{t('sources')}</h2>
              <ul>
                {view.revision.resolved_refs.map((reference) => (
                  <li key={reference.entry_id}>
                    {known?.entries.find(
                      (entry) =>
                        entry.entry_id === reference.entry_id &&
                        entry.version === reference.version,
                    )?.content.title ?? reference.entry_id}{' '}
                    · v{reference.version}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          <ol className="grid gap-4">
            {estimate.order.map((key) => {
              const step = view.revision.draft.steps.find((entry) => entry.key === key)!;
              const dependencies = view.revision.draft.edges
                .filter((edge) => edge.successor === key)
                .map((edge) => edge.predecessor);
              const line = estimate.lines.find((entry) => entry.key === key)!;
              const card = view.cards.find((entry) => entry.key === key);
              const runners = view.runners.filter(
                (runner) =>
                  runner.status !== 'offline' &&
                  runner.executors.includes(step.executor) &&
                  step.required_tools?.every((tool) => runner.tools.includes(tool)) !== false,
              );
              const selection = planId + ':' + key;
              const runnerId = runnerIds[selection] ?? '';
              const blocked = card?.inputs_ready === false;
              const order = card && orders.get(card.card_id);
              return (
                <li key={key}>
                  <Panel className="grid gap-2 break-words">
                    <h2 className="font-semibold">
                      {step.key} ·{' '}
                      {card ? <Link to={path + '/' + card.card_id}>{step.title}</Link> : step.title}
                    </h2>
                    <p>{step.description}</p>
                    <p className="project-tool-meta">
                      {t('role.' + step.role)} · {step.executor} · {step.model} ·{' '}
                      {t('stepTime', { count: step.estimate.minutes })}
                    </p>
                    {card && (
                      <p>
                        {t(
                          'dispatchStatus.' +
                            (card.status === 'pending' && blocked ? 'blocked' : card.status),
                        )}
                      </p>
                    )}
                    {card && states?.get(card.card_id)?.state ? (
                      <div className="flex min-w-0 flex-col items-start gap-1 text-sm">
                        <StateBadge state={states.get(card.card_id)!.state!} />
                        <StateSentence
                          state={states.get(card.card_id)!.state!}
                          className="text-muted"
                        />
                      </div>
                    ) : (
                      order && (
                        <p className="text-sm text-muted">
                          {t('orders:state.' + order.state)} · {intentLabel(t, order.reason)}
                        </p>
                      )
                    )}
                    {card?.handoff && (
                      <p>
                        {t('handoff.lastRelease', {
                          version: card.handoff.version,
                          date: formatDateTime(card.handoff.released_at),
                        })}
                        {card.handoff.revoked && ' · ' + t('handoff.revoked')}
                      </p>
                    )}
                    {card?.published && <p>{t('handoff.published')}</p>}
                    {current && card?.can_release && card.run_id && control?.review && (
                      <HandoffForm
                        key={card.run_id + ':' + (card.handoff?.version ?? 0)}
                        step={step}
                        runId={card.run_id}
                        revision={view.revision.revision}
                        version={card.handoff?.version ?? 0}
                        busy={dispatch.isPending}
                        submit={(body) =>
                          dispatch.mutate({
                            path: planPath(planId) + '/accept',
                            body,
                          })
                        }
                      />
                    )}
                    {current && control?.review && card?.handoff && !card.handoff.revoked && (
                      <Button
                        className="justify-self-start"
                        type="button"
                        variant="secondary"
                        disabled={dispatch.isPending}
                        onClick={() =>
                          dispatch.mutate({
                            path: planPath(planId) + '/revoke-handoff',
                            body: {
                              revision: view.revision.revision,
                              step: key,
                              expected_handoff: card.handoff!.version,
                            },
                          })
                        }
                      >
                        {t('handoff.revoke')}
                      </Button>
                    )}
                    {current &&
                      control?.manage &&
                      !blocked &&
                      !activeOrder(order) &&
                      !commission.isPending &&
                      !view.paused &&
                      plans.data?.enabled &&
                      card &&
                      (['pending', 'failed', 'cancelled', 'timed_out'].includes(card.status) ||
                        (card.status === 'review_required' && !card.can_release)) && (
                        <div className="flex flex-wrap items-end gap-2">
                          <label className="grid gap-1">
                            {t('runnerAssignment')}
                            <select
                              value={runnerId}
                              onChange={(event) =>
                                setRunnerIds({ ...runnerIds, [selection]: event.target.value })
                              }
                            >
                              <option value="">
                                {t(runners.length ? 'selectRunner' : 'noRunner')}
                              </option>
                              {runners.map((runner) => (
                                <option key={runner.id} value={runner.id}>
                                  {runner.name} · {t('runnerSlots', { count: runner.slots })}
                                </option>
                              ))}
                            </select>
                          </label>
                          <Button
                            variant="secondary"
                            disabled={
                              dispatch.isPending ||
                              !runners.some((runner) => runner.id === runnerId)
                            }
                            onClick={() =>
                              dispatch.mutate({
                                path: planPath(planId) + '/dispatch',
                                body: {
                                  revision: view.revision.revision,
                                  step: key,
                                  runner_id: runnerId,
                                },
                              })
                            }
                          >
                            {t('dispatchStep')}
                          </Button>
                        </div>
                      )}
                    <p>
                      {t('estimate')} · {cost(line.min_micros, line.max_micros)}{' '}
                      {line.reason && t('errors.' + line.reason)}
                    </p>
                    {dependencies.length > 0 && (
                      <p>
                        {t('depends')} · {dependencies.join(', ')}
                      </p>
                    )}
                    <ul className="list-disc ps-4">
                      {step.criteria.map((criterion, index) => (
                        <li key={index}>{criterion}</li>
                      ))}
                    </ul>
                    <code className="break-all">{step.check_command}</code>
                    {step.paths.length > 0 && (
                      <p>
                        {t('paths')} · {step.paths.join(', ')}
                      </p>
                    )}
                  </Panel>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </div>
  );
}

function RevisionChanges({ before, after }: { before: PlanRevision; after: PlanRevision }) {
  const { t } = useTranslation('planning');
  const old = before.draft;
  const next = after.draft;
  const previous = new Map(old.steps.map((step) => [step.key, step]));
  const existing = new Set(next.steps.map((step) => step.key));
  const removed = old.steps.filter((step) => !existing.has(step.key)).map((step) => step.title);
  const added = next.steps.filter((step) => !previous.has(step.key)).map((step) => step.title);
  const changed = next.steps
    .filter(
      (step) =>
        previous.has(step.key) && JSON.stringify(step) !== JSON.stringify(previous.get(step.key)),
    )
    .map((step) => step.title);
  const metadata = (
    [
      'request',
      'edges',
      'risks',
      'questions',
      'parallelism',
      'context_refs',
      'requirements',
    ] as const
  ).filter((key) => JSON.stringify(old[key]) !== JSON.stringify(next[key]));
  const pricesChanged =
    JSON.stringify(before.price_version) !== JSON.stringify(after.price_version);
  const sourcesChanged =
    JSON.stringify(before.resolved_refs) !== JSON.stringify(after.resolved_refs);
  return (
    <details>
      <summary>{t('revisionDiff', { version: before.revision })}</summary>
      {added.length > 0 && (
        <p>
          {t('added')} · {added.join(', ')}
        </p>
      )}
      {removed.length > 0 && (
        <p>
          {t('removed')} · {removed.join(', ')}
        </p>
      )}
      {changed.length > 0 && (
        <p>
          {t('changed')} · {changed.join(', ')}
        </p>
      )}
      {metadata.length > 0 && (
        <p>
          {t('changed')} · {metadata.map((key) => t('field.' + key)).join(', ')}
        </p>
      )}
      {pricesChanged && (
        <p className="break-words">
          {t('priceVersions')} · {before.price_version.join(', ') || t('unknown')} →{' '}
          {after.price_version.join(', ') || t('unknown')}
        </p>
      )}
      {sourcesChanged && (
        <p>
          {t('changed')} · {t('sources')}
        </p>
      )}
      {!added.length &&
        !removed.length &&
        !changed.length &&
        !metadata.length &&
        !pricesChanged &&
        !sourcesChanged && <p>{t('sameDraft')}</p>}
    </details>
  );
}
