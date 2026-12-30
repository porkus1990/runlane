import { meQuery } from '../../lib/auth.ts';
import { activeOrder, orderQuery } from '../../automation/api.ts';
import { OrderEvidence, DecisionGuide } from '../../automation/OrderEvidence.tsx';
import { OrderStatus } from '../../automation/OrderStatus.tsx';
import { useReviewReturn } from './Review.tsx';
import { CommentText } from './Comments.tsx';
import { Split } from './Split.tsx';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CardApprovals } from '../approvals/CardApprovals.tsx';
import { useUpdateAgentConfig } from '../../board/api.ts';
import { useCardSave } from './useCardSave.ts';
import { useArchive } from './useArchive.ts';
import { ConflictView } from './ConflictView.tsx';
import type { BoardData, CardDetail } from '../../board/types.ts';
import { errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { cardRunsQuery } from '../../runs/api.ts';
import { isFinalStatus } from '@runlane/shared';
import { MarkdownEditor, MarkdownView } from '../MarkdownEditor.tsx';
import { PluginSlot } from '../plugins/PluginSlot.tsx';
import { AgentSettings } from './AgentSettings.tsx';
import { Attachments } from './Attachments.tsx';
import { CardRuns, RunFooter } from './CardRuns.tsx';
import { Link } from '@tanstack/react-router';
import { Comments, CommentForm } from './Comments.tsx';
import { useQuestion } from './useQuestion.ts';
import { Dependencies } from './Dependencies.tsx';
import { History } from './History.tsx';
import { NoChanges, RunResults, RunWarnings } from './RunNotes.tsx';
import { NewProjectFields } from './NewProjectFields.tsx';
import { ScheduleFields } from './ScheduleFields.tsx';
import { Section } from './Section.tsx';
import { useEffect, useState } from 'react';
import { workspaceQuery } from '../../board/workspace.ts';
import { focusAnswer, takeAnswerWish } from '../../automation/state/focus.ts';
import { StateFooter } from './StateFooter.tsx';
import { ExternalReview } from './ExternalReview.tsx';
import { Result, StartOver } from './AfterRun.tsx';
import { openLinks } from './FollowUps.tsx';
import { nextStep } from './nextStep.ts';
import { StartCheck } from './StartCheck.tsx';
import { StartProblem } from './StartProblem.tsx';
import { TaskProperties } from './TaskProperties.tsx';
import { TaskTitle } from './TaskTitle.tsx';
import { StartCost, costBlocksStart } from '../run/CostPreview.tsx';
import { Recovery } from '../Recovery.tsx';
import { resolvePermissions } from '../../lib/permissions.ts';
import { CardOriginNote } from '../sync/CardOrigin.tsx';
import { ImportedText } from '../sync/ImportedText.tsx';
import { CardSyncHints } from '../sync/SyncHints.tsx';
import '../../styles/ticket.css';

export function TaskEditor({
  detail,
  board,
  onOpen,
  onClose,
  onArchived,
}: {
  detail: CardDetail;
  board: BoardData;
  onOpen: (ref: string) => void;
  onClose?: () => void;
  onArchived?: () => void;
}) {
  const { t } = useTranslation('card');
  const { card } = detail;
  const order = useQuery(orderQuery(card.id));
  const managed = activeOrder(order.data?.intent);
  const work = useQuery({
    ...workspaceQuery,
    select: (rows) => rows.byId.get(card.id)?.state,
  }).data;
  // The card's one state. Members get their buttons from the workspace, which knows their rights.
  const state = (order.data?.can_manage ? null : work) ?? order.data?.state ?? undefined;
  // Plan steps and series keep their own commands; they only get the new words.
  const stated = !!state && !order.data?.plan_id && !order.data?.intent?.series;
  const offers = (action: 'answer' | 'resume_approval') => stated && state.primary === action;
  const BodyView = card.external_ref?.provider === 'sync' ? ImportedText : MarkdownView;
  const returning = useReviewReturn();
  const [tab, setTab] = useState(returning ? 1 : 0);
  const { waiting, question } = useQuestion(detail);
  const answerCard = () => {
    setTab(0);
    focusAnswer();
  };
  // "Answer" was pressed on the tile: the field is there as soon as the open question is known.
  const waitingId = waiting?.id;
  useEffect(() => {
    if (waitingId && takeAnswerWish(card.ref)) focusAnswer();
  }, [waitingId, card.ref]);
  const { save, error: saveError, conflicts, resolve } = useCardSave(card);
  const agent = useUpdateAgentConfig(card.ref);
  const runs = useQuery(cardRunsQuery(card.ref));
  const latest = runs.data?.runs.at(-1);
  const running = latest && !isFinalStatus(latest.status);
  const step = nextStep({
    role: board.columns.find((c) => c.id === card.column_id)?.role,
    run: latest,
    pr: card.pr,
    openFollowUps: openLinks(detail.follow_ups).length,
  });
  const finished = latest?.status === 'succeeded' && step !== 'restart';
  const rights = resolvePermissions(board.permissions);
  const archive = useArchive(card, save, onArchived);
  const readOnly = !rights.edit;
  const me = useQuery(meQuery).data;
  const restricted =
    managed &&
    !!waiting &&
    !rights.admin &&
    (!order.data?.decision || order.data.decision.responsible !== 'user:' + me?.id);
  // Lead and owner are not bound by the project limits (HS-5).
  const limits = rights.manage ? undefined : (board.project.defaults.limits ?? undefined);
  const mayPlan = rights.manage || board.project.defaults.limits?.allow_schedule !== false;
  const saveAgent = (patch: Record<string, unknown>) => {
    const saved = agent.mutateAsync(patch);
    saved.catch(() => undefined);
    return saved;
  };
  const error = saveError ?? agent.error;
  const scheduleKey = JSON.stringify(card.schedule);
  const showChanges = () => {
    setTab(1);
    requestAnimationFrame(() => {
      const changes = document.getElementById('card-changes');
      changes?.querySelector<HTMLElement>('button[aria-expanded="false"]')?.click();
      changes?.scrollIntoView({ block: 'start' });
      changes?.focus({ preventScroll: true });
    });
  };
  const cost = runs.data?.cost;
  const names = [t('drawer.overview'), t('runs:list.title'), t('drawer.activity')];
  return (
    <section className="editor tk-editor" aria-label={t('workspace:order')}>
      <div className="tk-sheet">
        <div className="tk-inner">
          {readOnly ? (
            <h2 className="tk-title">{card.title}</h2>
          ) : (
            <TaskTitle title={card.title} cardRef={card.ref} save={save} />
          )}
          {!!detail.external_pending?.length && (
            <ExternalReview
              detail={detail}
              owner={rights.admin}
              elsewhere={stated && !!state.primary?.startsWith('confirm_')}
            />
          )}
          <div className="tk-tabs" role="tablist" aria-label={card.ref}>
            {names.map((name, i) => (
              <button
                type="button"
                key={i}
                id={'tk-tab-' + i}
                role="tab"
                aria-selected={tab === i}
                aria-controls={'tk-panel-' + i}
                tabIndex={i === tab ? 0 : -1}
                onClick={() => setTab(i)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                    e.preventDefault();
                    const dest = (i + (e.key === 'ArrowRight' ? 1 : 2)) % 3;
                    setTab(dest);
                    document.getElementById('tk-tab-' + dest)?.focus();
                  }
                }}
              >
                {name}
                {i === 1 && <span className="tk-count">{runs.data?.runs.length ?? '–'}</span>}
              </button>
            ))}
          </div>
          {card.archived && <p className="p-3">{t('archived')}</p>}
          <RunWarnings events={detail.events} />
          <NoChanges run={latest} />
          {detail.origin && (
            <p className="text-sm text-muted">
              {t('runs:followUps.origin')}{' '}
              <Link
                className="text-accent underline"
                to={'/projects/' + board.project.slug + '/' + detail.origin.ref}
              >
                {detail.origin.ref} · {detail.origin.title}
              </Link>
            </p>
          )}
          <CardOriginNote card={card} canManage={rights.manage} />
          <CardSyncHints card={card} canManage={rights.manage || rights.admin} />
          {error && (
            <p role="alert" className="text-danger">
              {errorText(t, error)}
            </p>
          )}
          {runs.error && <Recovery error={runs.error} />}
          {conflicts.map((conflict) => (
            <ConflictView key={conflict.field} conflict={conflict} onResolve={resolve} />
          ))}
          <div className="tk-layout">
            <div className="tk-main">
              {state && order.data && (
                <OrderStatus
                  code={card.kind === 'code'}
                  order={order.data}
                  state={state}
                  projectId={card.project_id}
                  parts={detail.follow_ups}
                />
              )}
              {!readOnly && (waiting || question) && (
                <section
                  aria-label={t('comment.question')}
                  className="flex flex-col gap-3 rounded-panel border border-warning/40 bg-[var(--attention)] p-4"
                >
                  <h3 className="font-semibold">{t('comment.question')}</h3>
                  {question && <CommentText comment={question} />}
                  {question && order.data?.decision?.question_id === question.id && (
                    <DecisionGuide projectId={card.project_id} decision={order.data.decision} />
                  )}
                  <div className="flex flex-wrap items-center gap-3">
                    {!offers('answer') && (
                      <Button className="brand" disabled={restricted} onClick={answerCard}>
                        {t('comment.write')}
                      </Button>
                    )}
                    {waiting && (
                      <Link className="tool text-sm" to={`/runs/${waiting.id}`}>
                        {t('comment.run')}
                      </Link>
                    )}
                  </div>
                </section>
              )}

              <CardApprovals cardRef={card.ref} noResume={offers('resume_approval')} />
              {order.data?.sources && (
                <OrderEvidence sources={order.data.sources} slug={board.project.slug} />
              )}
              {order.error && <Recovery error={order.error} />}
              {order.data && !state && (
                <OrderStatus
                  code={card.kind === 'code'}
                  order={order.data}
                  parts={detail.follow_ups}
                />
              )}
              {!card.archived && !stated && runs.data && <StartProblem data={runs.data} />}
              <div id="tk-panel-0" role="tabpanel" aria-labelledby="tk-tab-0" hidden={tab !== 0}>
                {finished && latest && !card.archived && (
                  <Result
                    card={card}
                    run={latest}
                    events={detail.events}
                    mayReview={!managed && rights.admin && step !== 'done' && step !== 'follow'}
                    board={board}
                    followUps={managed ? [] : (detail.follow_ups ?? [])}
                    readOnly={readOnly}
                  />
                )}
                <div id="ws-description">
                  {readOnly ? (
                    <>
                      <h2>{t('body')}</h2>
                      <BodyView text={card.body} />
                      {card.acceptance && (
                        <>
                          <h2>{t('acceptance')}</h2>
                          <MarkdownView text={card.acceptance} />
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      <MarkdownEditor
                        label={t('body')}
                        draftKey={card.id + ':body'}
                        value={card.body}
                        view={BodyView}
                        onSave={(body, base) => save({ body }, { body: base })}
                        compact
                      />
                      <MarkdownEditor
                        label={t('acceptance')}
                        draftKey={card.id + ':acceptance'}
                        value={card.acceptance}
                        onSave={(acceptance, base) => save({ acceptance }, { acceptance: base })}
                        compact
                        checklist
                      />
                    </>
                  )}
                </div>
                <Attachments cardRef={card.ref} canEdit={!readOnly && !card.archived} />
                <RunResults
                  cardRef={card.ref}
                  events={detail.events}
                  acceptance={card.acceptance}
                  onTake={
                    readOnly || card.archived || step === 'done' || step === 'follow'
                      ? undefined
                      : (acceptance) =>
                          void save({ acceptance }, { acceptance: card.acceptance }).catch(
                            () => undefined,
                          )
                  }
                />
                <section className="tk-comments">
                  <h2>
                    {t('drawer.comments')}{' '}
                    <span className="tk-count">{detail.comments.length}</span>
                  </h2>
                  <Comments detail={detail} />
                  {(rights.edit || rights.review) && (
                    <CommentForm detail={detail} commentOnly={readOnly || restricted} />
                  )}
                </section>
                {!readOnly && (
                  <>
                    {card.kind === 'new_project' && (
                      <NewProjectFields
                        cardId={card.id}
                        fields={card.fields}
                        onSave={(fields) => save({ fields })}
                      />
                    )}
                    {rights.admin && (
                      <PluginSlot
                        slot="card-panel"
                        kind={card.custom_kind}
                        context={{ card_id: card.id }}
                      />
                    )}
                  </>
                )}
              </div>
              <div id="tk-panel-1" role="tabpanel" aria-labelledby="tk-tab-1" hidden={tab !== 1}>
                <CardRuns
                  managed={managed || stated}
                  stated={!!state}
                  card={card}
                  board={board}
                  readOnly={readOnly}
                />
              </div>
              <div id="tk-panel-2" role="tabpanel" aria-labelledby="tk-tab-2" hidden={tab !== 2}>
                {tab === 2 && <History events={detail.events} />}
              </div>
              {!readOnly && (
                <>
                  {!card.archived &&
                    !stated &&
                    runs.data &&
                    !finished &&
                    (!running || latest?.status === 'queued') && (
                      <div className="tk-prep">
                        <StartCheck
                          board={board}
                          card={card}
                          capacity={runs.data.capacity}
                          runsToday={runs.data.runs_today}
                          waitingFor={runs.data.waiting_for}
                          queued={latest?.status === 'queued'}
                        />
                      </div>
                    )}
                  {runs.data?.cost_error && (
                    <p role="alert">{t('planning:errors.' + runs.data.cost_error)}</p>
                  )}
                  {!stated && !running && !finished && !card.archived && cost && (
                    <Section
                      title={t('drawer.costs')}
                      open={!!costBlocksStart(cost) || cost.strict}
                    >
                      <StartCost cost={cost} />
                    </Section>
                  )}
                  <div className="tk-extra" hidden={tab !== 0}>
                    <Section
                      title={t('drawer.extras')}
                      open={!!card.schedule || card.depends_on.length > 0}
                    >
                      <p className="text-sm text-muted">{t('kindHint.' + card.kind)}</p>
                      <Section title={t('agent.title')}>
                        <AgentSettings
                          owner={rights.admin}
                          limits={limits}
                          cardId={card.id}
                          code={card.kind === 'code'}
                          config={card.agent_config}
                          onSave={saveAgent}
                        />
                      </Section>
                      <Section title={t('schedule.title')} open={card.schedule !== null}>
                        {mayPlan ? (
                          <ScheduleFields
                            key={scheduleKey}
                            schedule={card.schedule}
                            onSave={(schedule) => void save({ schedule }).catch(() => undefined)}
                          />
                        ) : (
                          <p className="text-sm text-muted">{t('schedule.leadOnly')}</p>
                        )}
                      </Section>
                      <Split board={board} card={card} />
                      <Section title={t('depends.title')} open={card.depends_on.length > 0}>
                        <Dependencies
                          detail={detail}
                          board={board}
                          onSave={(depends_on) => void save({ depends_on }).catch(() => undefined)}
                          onOpen={onOpen}
                        />
                      </Section>

                      {!managed &&
                        (!state || state.id === 'done') &&
                        finished &&
                        !running &&
                        !card.archived && <StartOver card={card} />}
                      <Button variant="secondary" onClick={archive}>
                        {card.archived ? t('restore') : t('archive')}
                      </Button>
                    </Section>
                  </div>
                </>
              )}
            </div>
            <TaskProperties
              // The owner may move a card with a state wherever they like.
              managed={managed && !(stated && order.data?.can_manage)}
              card={card}
              board={board}
              save={save}
            />
          </div>
        </div>
      </div>
      {stated ? (
        <StateFooter
          card={card}
          board={board}
          state={state}
          close={onClose}
          onAnswer={answerCard}
          onDecide={() => {
            const panel = document.getElementById('card-approvals');
            panel?.scrollIntoView({ block: 'start' });
            panel?.focus({ preventScroll: true });
          }}
          onChanges={showChanges}
        />
      ) : order.isLoading ? (
        // No buttons of the old kind while the card's state is still on its way.
        <footer className="tk-footer">
          <div className="tk-actions">
            <span className="tk-cap" />
            {onClose && (
              <button className="btn tk-dismiss" onClick={onClose}>
                {t('common:close')}
              </button>
            )}
          </div>
        </footer>
      ) : (
        <RunFooter
          order={order.data}
          orderUnavailable={order.isLoading || !!order.error}
          externalPending={!!detail.external_pending?.length}
          card={card}
          board={board}
          close={onClose}
          followUps={detail.follow_ups}
          onKind={() => void save({ kind: 'code' }).catch(() => undefined)}
          onChanges={showChanges}
        />
      )}
    </section>
  );
}
