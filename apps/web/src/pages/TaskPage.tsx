import { useConfirm } from '../components/Confirmation.tsx';
import { StartCost, costBlocksStart } from '../components/run/CostPreview.tsx';
import { isPractice } from '../lib/practice.ts';
import { useNotice } from '../app/notice.ts';
import { executionProfileOf, isFinalStatus } from '@werkbank/shared';
import { lazy, Suspense, useEffect, useState } from 'react';
import { TaskAgent } from '../components/card/TaskAgent.tsx';
import { useDraft } from '../board/draft.ts';
import '../styles/task.css';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api.ts';
import {
  Link,
  useLocation,
  useNavigate,
  useParams,
  useRouter,
  useSearch,
} from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import {
  boardQuery,
  cardQuery,
  projectsQuery,
  useUpdateAgentConfig,
  useUpdateCard,
} from '../board/api.ts';
import { type BoardData, type CardDetail } from '../board/types.ts';
import { attention, workspaceQuery, type WorkCard } from '../board/workspace.ts';
import { AgentIcon, Glyph, ProjectGlyph } from '../components/Glyph.tsx';
import { Badge, WorkBadge } from '../components/home/Overview.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { TaskRepository } from '../components/project/TaskRepository.tsx';
import { useQuestion } from '../components/card/useQuestion.ts';
import { ReviewPage } from '../components/card/ReviewPage.tsx';
import { Recovery } from '../components/Recovery.tsx';
import {
  cardRunsQuery,
  runnersQuery,
  useAutomation,
  useLiveRuns,
  useRunAction,
} from '../runs/api.ts';
import { formatDateTime } from '../i18n/format.ts';
import { isWorking } from '../runs/format.ts';
import { useSave } from '../settings/automation.tsx';

const TaskEditor = lazy(async () => ({
  default: (await import('../components/card/TaskEditor.tsx')).TaskEditor,
}));
const MarkdownView = lazy(async () => ({
  default: (await import('../components/MarkdownEditor.tsx')).MarkdownView,
}));

function TaskTitle({ title, cardRef }: { title: string; cardRef: string }) {
  const { t } = useTranslation('card');
  const update = useUpdateCard(cardRef);
  const draft = useDraft(title, (value) => {
    const next = value.trim();
    if (next && next !== title) update.mutate({ title: next });
  });
  return (
    <div className="editor task-title">
      <textarea
        aria-label={t('title')}
        value={draft.value}
        rows={1}
        maxLength={300}
        required
        onChange={(event) => draft.set(event.target.value.replace(/[\r\n]+/g, ' '))}
        onBlur={() => {
          if (!draft.value.trim()) draft.reset();
          else draft.commit();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
      />
      {update.error && <Recovery error={update.error} />}
    </div>
  );
}

function Task() {
  const { slug, ref } = useParams({ strict: false }) as { slug: string; ref: string };
  const router = useRouter();
  const search = useSearch({ strict: false });
  const requestedReview = search['review'] === true;
  const editing = !isPractice && search['edit'] === true;
  const source = useLocation({ select: (location) => location.state.fromWorkspace });
  const navigate = useNavigate();
  const { t } = useTranslation('workspace');
  const board = useQuery(boardQuery(slug));
  const detail = useQuery(cardQuery(ref));
  const projects = useQuery(projectsQuery);
  const work = useQuery(workspaceQuery);
  useLiveRuns();
  const item = detail.data && work.data?.byId.get(detail.data.card.id);
  const [reviewDecision, setReviewDecision] = useState<'accept' | 'revise'>();
  const [keepReview, setKeepReview] = useState(false);
  const capacity = useQuery({ ...cardRunsQuery(ref), enabled: !!item?.blocked }).data?.capacity;
  const back = () => {
    if (source === '/projects/' + slug) void navigate({ to: source, replace: true });
    else if (router.history.canGoBack()) router.history.back();
    else void navigate({ to: '/board', search: { project: slug } });
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) back();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });
  const err = detail.error ?? board.error ?? work.error;
  if (err) return <Recovery error={err} />;
  if (!board.data || !detail.data || !work.data) return <p>{t('common:loading')}</p>;
  const { card } = detail.data;
  if ((!item && !editing) || card.project_id !== board.data.project.id)
    return <p>{t('common:notFound.title')}</p>;
  const project = board.data.project;
  const projectProfile = executionProfileOf(project.defaults);
  const ready =
    item?.blocked &&
    projectProfile !== 'isolated' &&
    projectProfile !== null &&
    !item.missingBody &&
    !item.missingRepo &&
    !item.missingRunner &&
    capacity &&
    capacity.status !== 'offline';
  const task = '/tasks/' + slug + '/' + ref;
  const canEdit = board.data.permissions?.edit !== false;
  const review =
    item &&
    (attention(item) === 'review' || requestedReview || keepReview) &&
    card.pr?.state === 'open' &&
    /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/i.test(card.pr.url) &&
    (!board.data.permissions || board.data.permissions.review);
  return (
    <>
      <button className="quiet back" onClick={back}>
        <Glyph name="ArrowLeft" size={16} />
        {t('back')}
      </button>
      <div className="taskmeta">
        <ProjectGlyph small index={projects.data?.findIndex((p) => p.id === project.id) ?? 0} />
        {project.name}
        {editing && canEdit ? (
          <h1 className="task-reference">{ref}</h1>
        ) : (
          <em>
            {editing || isPractice ? (
              ref
            ) : (
              <Link
                to={task}
                search={{ edit: true }}
                state={{ fromWorkspace: source }}
                replace
                className="task-edit-link"
                title={t(canEdit ? 'editTask' : 'openCard')}
              >
                {ref}
              </Link>
            )}
          </em>
        )}
        {!item ? (
          <Badge text={t('card:archived')} color="gray" />
        ) : reviewDecision === 'revise' ? (
          <Badge text={t('reworkRequested')} color="green" />
        ) : ready ? (
          <Badge text={t('startReady')} color="green" />
        ) : item.status === 'running' ? (
          <Badge text={t('runs:status.running')} color="green" />
        ) : !item.status && !item.scheduled && !attention(item) && item.role !== 'done' ? (
          <Badge text={t('draft')} color="green" />
        ) : (
          <WorkBadge card={item} />
        )}
        {!isPractice && item && (
          <Link
            className={editing ? 'btn task-mode' : 'btn edit-shortcut'}
            to={task}
            search={editing ? {} : { edit: true }}
            state={{ fromWorkspace: source }}
            replace
          >
            <Glyph name={editing ? 'Eye' : canEdit ? 'Pencil' : 'FileText'} size={15} />
            {t(editing ? 'readTask' : canEdit ? 'editTask' : 'openCard')}
          </Link>
        )}
      </div>
      {editing && canEdit ? (
        <TaskTitle title={card.title} cardRef={card.ref} />
      ) : (
        <h1>{card.title}</h1>
      )}
      {!!detail.data.external_pending?.length && (
        <ExternalReview detail={detail.data} owner={!board.data.permissions} />
      )}
      {editing ? (
        <Suspense fallback={<p role="status">{t('common:loading')}</p>}>
          <TaskEditor
            detail={detail.data}
            board={board.data}
            onOpen={(next) =>
              void navigate({
                to: '/tasks/' + slug + '/' + next,
                search: { edit: true },
                state: { fromWorkspace: source },
              })
            }
          />
        </Suspense>
      ) : review ? (
        <ReviewPage
          key={ref}
          card={card}
          onDecisionStart={() => setKeepReview(true)}
          onDecision={setReviewDecision}
        />
      ) : (
        <TaskBody key={ref} detail={detail.data} board={board.data} item={item!} />
      )}
    </>
  );
}
function ExternalReview({ detail, owner }: { detail: CardDetail; owner: boolean }) {
  const { t } = useTranslation('workspace');
  const ask = useConfirm();
  const client = useQueryClient();
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const runs = useQuery(cardRunsQuery(detail.card.ref));
  const save = useMutation({
    mutationFn: (body: { operation_id: string; performed: boolean; reason: string }) =>
      api('/cards/' + detail.card.id + '/resolve-external', { method: 'POST', body }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['card'] }),
  });
  return (
    <>
      {detail.external_pending?.map((op) => {
        const run = runs.data?.runs.find((r) => r.id === op.run_id);
        if (!run || !isFinalStatus(run.status)) return null;
        return (
          <div key={op.id} className="notice amber" role="alert">
            <div>
              <h3>{t('verifyAction')}</h3>
              <p>
                {op.tool} · {op.id}
              </p>
              <p>{owner ? t('checkProvider') : t('owner')}</p>
              {owner && (
                <>
                  <label className="grid gap-1">
                    {t('externalDecisionReason')}
                    <input
                      className="rounded-control border border-border bg-bg p-2"
                      maxLength={500}
                      value={reasons[op.id] ?? ''}
                      onChange={(event) => setReasons({ ...reasons, [op.id]: event.target.value })}
                    />
                  </label>
                  <div className="options">
                    {(op.tool === 'gmail.send' ? [true] : [true, false]).map((performed) => (
                      <button
                        key={String(performed)}
                        className="btn"
                        disabled={save.isPending || (reasons[op.id]?.trim().length ?? 0) < 8}
                        onClick={async () => {
                          if (await ask(t(performed ? 'confirmPerformed' : 'confirmAbsent')))
                            save.mutate({
                              operation_id: op.id,
                              performed,
                              reason: reasons[op.id]!,
                            });
                        }}
                      >
                        {t(performed ? 'performed' : 'absent')}
                      </button>
                    ))}
                  </div>
                </>
              )}
              {save.error && <Recovery error={save.error} />}
            </div>
          </div>
        );
      })}
    </>
  );
}
function TaskBody({
  detail,
  board,
  item,
}: {
  detail: CardDetail;
  board: BoardData;
  item: WorkCard;
}) {
  const { t } = useTranslation('workspace');
  const { card } = detail;
  const navigate = useNavigate();
  const notify = useNotice();
  const task = '/tasks/' + board.project.slug + '/' + card.ref;
  const source = useLocation({ select: (location) => location.state.fromWorkspace });
  const canEdit = board.permissions?.edit !== false;
  const owner = !board.permissions;
  const [dialog, setDialog] = useState('');
  const [text, setText] = useState('');
  const runs = useQuery({ ...cardRunsQuery(card.ref), refetchInterval: 15000 });
  const latest = runs.data?.runs.at(-1);
  const cap = runs.data?.capacity;
  const profile = executionProfileOf(board.project.defaults);
  const executionBlock =
    cap?.reason ??
    (profile === 'isolated' ? 'vm_unavailable' : profile === null ? 'unknown_profile' : null);
  const executor =
    cap?.executor ??
    (latest && !isFinalStatus(latest.status) ? latest.executor : undefined) ??
    card.agent_config.executor ??
    board.project.defaults.executor ??
    'claude-code';
  const agent =
    executor === 'codex-cli'
      ? 'Codex'
      : t('card:agent.names.' + executor, { defaultValue: executor ?? '–' });
  const runners = useQuery({ ...runnersQuery, enabled: owner, refetchInterval: 15000 });
  const assigned = card.agent_config.runner_selector?.runner_id ?? board.project.defaults.runner;
  const runner = runners.data?.find((r) => r.id === assigned || r.name === assigned);
  const eligibleRunners =
    runners.data?.filter((r) => r.status !== 'offline' && cap?.eligible?.includes(r.id)) ?? [];
  const login = useQuery({
    queryKey: ['codex-login'],
    queryFn: () => api<{ status: string }>('/connections/codex-login'),
    enabled: owner && item.blocked && runner?.kind === 'embedded' && executor === 'codex-cli',
    retry: false,
    staleTime: 15000,
  });
  const signedIn =
    runner?.kind === 'embedded' &&
    executor === 'codex-cli' &&
    ['chatgpt', 'apiKey'].includes(login.data?.status ?? '');
  const [selection, setSelection] = useState('');
  const repo = board.repos.find((r) => r.primary) ?? board.repos[0];
  const auto = useAutomation(owner);
  const automation = useSave();
  const update = useUpdateCard(card.ref);
  const config = useUpdateAgentConfig(card.ref);
  const changingAgent = useIsMutating({ mutationKey: ['agent-config', card.ref] });
  const action = useRunAction();
  const { waiting, question } = useQuestion(detail);
  const optionEvent =
    question &&
    detail.events.findLast(
      (e) => e.type === 'question_options' && e.payload.question_id === question.id,
    );
  const choices = optionEvent?.payload.choices as
    import('@werkbank/shared').QuestionChoices | undefined;
  const [picked, setPicked] = useState<{ questionId: string; optionId: string }>();
  const chosen = choices?.options.find(
    (o) => o.id === picked?.optionId && question?.id === picked?.questionId,
  );
  const putContext = (context: string) =>
    setText((draft) => [draft.trim(), context].filter(Boolean).join('\n\n').slice(0, 600));
  const close = () => setDialog('');
  const steps = [
    {
      id: 'body',
      ok: !!card.body.trim(),
      icon: 'FileText',
      title: t('addBody'),
      hint: t('bodyHint'),
      action: t('complete'),
      done: t('bodySaved'),
      value: card.body,
    },
    ...(card.kind === 'code'
      ? [
          {
            id: 'repo',
            ok: !!repo,
            icon: 'GitBranch',
            title: t('linkRepo'),
            hint: t('repoHint'),
            action: t('connect'),
            done: repo?.name,
            value: repo
              ? t('project:providers.' + repo.provider) + ' · ' + repo.default_branch
              : '',
          },
        ]
      : []),
    ...(cap
      ? [
          {
            id: 'runner',
            ok: !!runner && cap.status !== 'offline',
            icon: 'Cpu',
            title: t('assign'),
            hint: executionBlock
              ? t('project:execution.' + executionBlock)
              : t('runnerHint', { agent }),
            action: t('choose'),
            done: runner?.name,
            value: signedIn
              ? t('agentSignedIn', { agent })
              : agent + ' · ' + t('home:desk.' + cap.status),
          },
        ]
      : []),
  ];
  const n = steps.filter((s) => s.ok).length;
  const ready = n === steps.length;
  const progress = t('progress', { n, total: steps.length });
  const blocked = detail.events.findLast((e) => e.type === 'start_blocked');
  const time = (v: string) => formatDateTime(v, { hour: '2-digit', minute: '2-digit' });
  const error = runs.error ?? action.error ?? runners.error ?? auto.error ?? automation.error;
  const busy = cap?.status === 'busy' || auto.data?.budget_exhausted;
  const info = (
    <section>
      <div className="panel pad">
        <h2>
          {isPractice ? (
            t('order')
          ) : (
            <Link
              to={task}
              search={{ edit: true }}
              state={{ fromWorkspace: source }}
              replace
              className="task-edit-link"
              title={t(canEdit ? 'editTask' : 'openCard')}
            >
              {t('order')}
            </Link>
          )}
        </h2>
        <div className="property">
          <span>
            <Glyph name="Bot" size={16} />
            {t('agent')}
          </span>
          {!isPractice &&
          canEdit &&
          !card.archived &&
          runs.data &&
          (!latest || isFinalStatus(latest.status)) ? (
            <TaskAgent
              board={board}
              card={card}
              offline={!item.blocked && cap?.status === 'offline'}
              effective={{ executor, name: agent }}
              disabled={action.isPending}
            />
          ) : (
            <b>{agent}</b>
          )}
        </div>
        {[
          [t('card:kind'), t('board:kind.' + card.kind), 'CodeXml'],
          [t('card:priority'), t('board:priority.' + card.priority), 'ChartNoAxesColumn'],
          [
            'Repository',
            repo?.name ??
              (isPractice && !item.missingRepo ? board.project.slug + '-web' : t('missing')),
            'GitBranch',
          ],
          ['Runner', runner?.name ?? t('unassigned'), 'Cpu'],
        ].map(([label, value, icon]) => (
          <div key={label} className="property">
            <span>
              <Glyph name={icon!} size={16} />
              {label}
            </span>
            <b>{value}</b>
          </div>
        ))}
      </div>
      <div className="pad">
        <h3>{t('home:desk.history')}</h3>
        {item.blocked ? (
          <>
            <p>{t('stepsDone', { progress })}</p>
            {blocked && <p>{time(blocked.created_at) + ' · ' + t('requested')}</p>}
          </>
        ) : (
          <p>
            {card.ref +
              ' · ' +
              (waiting
                ? t('question')
                : item.accepted
                  ? t('accepted')
                  : latest
                    ? t('runs:status.' + latest.status)
                    : t('draft'))}
          </p>
        )}
        <p>{time(card.created_at) + ' · ' + t('created')}</p>
      </div>
    </section>
  );
  const canStart =
    ready &&
    canEdit &&
    !executionBlock &&
    !!runs.data &&
    !runs.data.waiting_for.length &&
    !runs.data.cost_error &&
    !costBlocksStart(runs.data.cost) &&
    (!owner || !auto.isPending) &&
    !auto.data?.paused &&
    !action.isPending &&
    !runs.error &&
    !auto.error &&
    !runners.error &&
    !update.isPending &&
    !changingAgent;
  if (item.blocked && canEdit)
    return (
      <div className="grid detail">
        <section>
          <div className={'notice ' + (ready ? 'green' : 'amber')}>
            <Glyph name={ready ? 'CircleCheck' : 'TriangleAlert'} size={21} />
            <div>
              <h3>{t(ready ? 'ready' : 'notStarted')}</h3>
              <p>{t(ready ? 'completeAll' : 'manual')}</p>
            </div>
          </div>
          <div className="panel steps">
            <div className="between">
              <h2>{t('prepare')}</h2>
              <em>{progress}</em>
            </div>
            {steps.map((s, i) => (
              <div className="step" key={s.id}>
                {s.ok ? (
                  <b className="green">
                    <Glyph name="CircleCheck" size={22} />
                  </b>
                ) : (
                  <Glyph name={s.icon} size={21} />
                )}
                <div>
                  <h3>{s.ok ? s.done : s.title}</h3>
                  <p>{s.ok ? s.value : s.hint}</p>
                </div>
                {s.id !== 'body' && !owner ? (
                  <em>{t('owner')}</em>
                ) : (
                  <button
                    className={'btn ' + (i === steps.findIndex((x) => !x.ok) ? 'primary' : '')}
                    onClick={() => {
                      setSelection(
                        runner?.id ?? (eligibleRunners.length === 1 ? eligibleRunners[0]!.id : ''),
                      );
                      setText(s.id === 'body' && !card.body.trim() ? card.acceptance : card.body);
                      setDialog(s.id);
                    }}
                  >
                    {s.ok ? t('change') : s.action}
                  </button>
                )}
              </div>
            ))}
            {runs.data?.cost_error && (
              <p role="alert">{t('planning:errors.' + runs.data.cost_error)}</p>
            )}
            <StartCost cost={runs.data?.cost} />
            {executionBlock && !cap && (
              <p role="status">{t('project:execution.' + executionBlock)}</p>
            )}
            <div className="between start">
              <span>
                {runs.data?.waiting_for.length
                  ? t('dependencies')
                  : ready
                    ? [agent, runner?.name].filter(Boolean).join(' · ')
                    : t('noQueue')}
              </span>
              <button
                className="btn primary"
                disabled={!canStart}
                onClick={() =>
                  action.mutate(
                    { type: 'start', cardRef: card.ref },
                    {
                      onSuccess: ({ run }) =>
                        notify(
                          t(
                            isPractice
                              ? 'demo:practice.started'
                              : run.status === 'queued'
                                ? 'queuedStart'
                                : 'requested',
                          ),
                        ),
                    },
                  )
                }
              >
                <Glyph name="Play" size={16} />
                {t(busy ? 'enqueue' : 'start')}
              </button>
            </div>
          </div>
          {error && <Recovery error={error} />}
          {auto.data?.paused && owner && (
            <button
              className="btn"
              disabled={automation.isPending}
              onClick={() =>
                automation.mutate({ paused: false }, { onSuccess: () => notify(t('resumed')) })
              }
            >
              <Glyph name="Play" size={16} />
              {t('resume')}
            </button>
          )}
          {dialog === 'body' && (
            <Dialog workspace title={t('addBody')} onClose={close}>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (text.trim()) update.mutate({ body: text.trim() }, { onSuccess: close });
                }}
              >
                <label>
                  {t('card:body')}
                  <textarea
                    required
                    data-autofocus
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                  />
                </label>
                {update.error && <Recovery error={update.error} />}
                <button
                  type="submit"
                  className="btn primary"
                  disabled={!text.trim() || update.isPending}
                >
                  {t('save')}
                </button>
              </form>
            </Dialog>
          )}
          {dialog === 'repo' && (
            <TaskRepository project={board.project} repos={board.repos} close={close} />
          )}
          {dialog === 'runner' && (
            <Dialog workspace title={t('assign')} onClose={close}>
              <p>{t('runnerAccess', { project: board.project.name })}</p>
              <label>
                {t('availableRunner')}
                <select value={selection} onChange={(e) => setSelection(e.target.value)}>
                  <option value="">–</option>
                  {eligibleRunners.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} · {agent} · {t('home:desk.' + r.status)}
                    </option>
                  ))}
                </select>
              </label>
              {config.error && <Recovery error={config.error} />}
              {cap?.status === 'offline' && <p role="status">{t('runnerUnavailable')}</p>}
              {eligibleRunners.length === 0 && (
                <Link className="btn" to="/agents" hash="runners">
                  {t('setup')}
                </Link>
              )}
              <button
                className="btn primary"
                disabled={!selection || !cap?.eligible?.includes(selection) || config.isPending}
                onClick={() =>
                  config.mutate(
                    { runner_selector: { runner_id: selection } },
                    {
                      onSuccess: () => {
                        void runs.refetch();
                        close();
                      },
                    },
                  )
                }
              >
                {t('apply')}
              </button>
            </Dialog>
          )}
        </section>
        {info}
      </div>
    );
  const running = latest && isWorking(latest.status);
  return (
    <div className="grid detail">
      <div className="panel pad shrink">
        <h2>
          {waiting
            ? t('asks', { agent })
            : item.accepted
              ? t('runs:result.title')
              : !latest
                ? t('card:body')
                : t('status')}
        </h2>
        {!question?.body && !latest?.result?.summary && card.body && !isPractice ? (
          <div className={'editor task-description' + (card.body.length > 360 ? ' long-body' : '')}>
            <Suspense fallback={<p>{card.body}</p>}>
              <MarkdownView text={card.body} />
            </Suspense>
          </div>
        ) : (
          <p>{question?.body || latest?.result?.summary || card.body || t('emptyBody')}</p>
        )}
        {waiting && canEdit ? (
          <>
            <div className="options">
              {choices && question ? (
                choices.options.map((o, index) => (
                  <button
                    key={o.id}
                    className="btn"
                    type="button"
                    aria-pressed={chosen?.id === o.id}
                    onClick={() => {
                      setPicked({ questionId: question.id, optionId: o.id });
                      setText(o.answer);
                    }}
                  >
                    <Glyph name={index === 0 ? 'Check' : 'Minus'} size={16} />
                    {o.label}
                    {choices.recommended_option_id === o.id ? ' · ' + t('recommendedChoice') : ''}
                  </button>
                ))
              ) : (
                <>
                  <button
                    className="btn"
                    onClick={() =>
                      putContext(
                        [
                          board.project.name + ' · ' + card.ref + ' · ' + card.title,
                          card.body.trim(),
                        ]
                          .filter(Boolean)
                          .join('\n'),
                      )
                    }
                  >
                    <Glyph name="FileText" size={16} />
                    {t('insertTaskContext')}
                  </button>
                  {!!card.acceptance?.trim() && (
                    <button className="btn" onClick={() => putContext(card.acceptance)}>
                      <Glyph name="Check" size={16} />
                      {t('insertAcceptance')}
                    </button>
                  )}
                </>
              )}
            </div>
            {choices?.rationale && <p>{choices.rationale}</p>}
            {chosen?.consequence && <p>{chosen.consequence}</p>}
            <label>
              {t('reply')}
              <textarea
                value={text}
                maxLength={600}
                onChange={(e) => setText(e.target.value)}
                placeholder={t('replyHint')}
              />
            </label>
            <button
              className="btn primary"
              disabled={action.isPending}
              onClick={() => {
                if (!text.trim()) {
                  notify(t('answerRequired'));
                  return;
                }
                action.mutate(
                  {
                    type: 'input',
                    id: waiting.id,
                    text: text.trim(),
                    ...(question && { question_id: question.id }),
                    ...(chosen && { option_id: chosen.id }),
                  },
                  {
                    onSuccess: () => {
                      notify(t(isPractice ? 'demo:practice.replied' : 'answerSaved'));
                      void navigate({ to: '/' });
                    },
                  },
                );
              }}
            >
              <Glyph name="Send" size={16} />
              {t('send')}
            </button>
          </>
        ) : running ? (
          <Link className="flex task-run" to={isPractice ? '/agents' : '/runs/' + latest.id}>
            <AgentIcon executor={latest.executor} />
            <span className="live" />
            {t('activeRun')}
          </Link>
        ) : (
          <Link to="/board" search={{ project: board.project.slug }} className="btn">
            <Glyph name="Columns3" size={16} />
            {t('toBoard')}
          </Link>
        )}
        {error && <Recovery error={error} />}
      </div>
      {info}
    </div>
  );
}
function TaskPage() {
  const { ref } = useParams({ strict: false });
  return <Task key={ref} />;
}

export default TaskPage;
