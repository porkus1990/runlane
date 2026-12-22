import { useNotice } from '../app/notice.ts';
import { isFinalStatus } from '@werkbank/shared';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api.ts';
import { Link, useNavigate, useParams, useRouter, useSearch } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { defineRoute } from '../app/route.ts';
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
import { Repositories } from '../components/project/ProjectSettings.tsx';
import { useQuestion } from '../components/card/Comments.tsx';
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

function Task() {
  const { slug, ref } = useParams({ strict: false }) as { slug: string; ref: string };
  const router = useRouter();
  const requestedReview = useSearch({ strict: false })['review'] === true;
  const navigate = useNavigate();
  const { t } = useTranslation('workspace');
  const board = useQuery(boardQuery(slug));
  const detail = useQuery(cardQuery(ref));
  const projects = useQuery(projectsQuery);
  const work = useQuery(workspaceQuery);
  useLiveRuns();
  const item = detail.data && work.data?.byId.get(detail.data.card.id);
  const capacity = useQuery({ ...cardRunsQuery(ref), enabled: !!item?.blocked }).data?.capacity;
  const back = () =>
    router.history.canGoBack() ? router.history.back() : void navigate({ to: '/board' });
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
  if (!item || card.project_id !== board.data.project.id)
    return <p>{t('common:notFound.title')}</p>;
  const project = board.data.project;
  const ready =
    item.blocked &&
    !item.missingBody &&
    !item.missingRepo &&
    !item.missingRunner &&
    capacity &&
    capacity.status !== 'offline';
  const edit = '/projects/' + slug + '/' + ref;
  const review =
    (attention(item) === 'review' || requestedReview) &&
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
        <em>
          <Link to={edit} title={t('openCard')}>
            {ref}
          </Link>
        </em>
        {ready ? (
          <Badge text={t('startReady')} color="green" />
        ) : item.status === 'running' ? (
          <Badge text={t('runs:status.running')} color="green" />
        ) : (
          <WorkBadge card={item} />
        )}
      </div>
      <h1>{card.title}</h1>
      {!!detail.data.external_pending?.length && (
        <ExternalReview detail={detail.data} owner={!board.data.permissions} />
      )}
      {review ? (
        <ReviewPage key={ref} card={card} close={back} />
      ) : (
        <TaskBody key={ref} detail={detail.data} board={board.data} item={item} />
      )}
    </>
  );
}
function ExternalReview({ detail, owner }: { detail: CardDetail; owner: boolean }) {
  const { t } = useTranslation('workspace');
  const client = useQueryClient();
  const runs = useQuery(cardRunsQuery(detail.card.ref));
  const save = useMutation({
    mutationFn: (body: { operation_id: string; performed: boolean }) =>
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
                <div className="options">
                  {[true, false].map((performed) => (
                    <button
                      key={String(performed)}
                      className="btn"
                      disabled={save.isPending}
                      onClick={() => {
                        if (confirm(t(performed ? 'confirmPerformed' : 'confirmAbsent')))
                          save.mutate({ operation_id: op.id, performed });
                      }}
                    >
                      {t(performed ? 'performed' : 'absent')}
                    </button>
                  ))}
                </div>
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
  const editor = '/projects/' + board.project.slug + '/' + card.ref;
  const canEdit = board.permissions?.edit !== false;
  const owner = !board.permissions;
  const [dialog, setDialog] = useState('');
  const [text, setText] = useState('');
  const runs = useQuery({ ...cardRunsQuery(card.ref), refetchInterval: 15000 });
  const latest = runs.data?.runs.at(-1);
  const cap = runs.data?.capacity;
  const executor =
    cap?.executor ??
    latest?.executor ??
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
  const [selection, setSelection] = useState('');
  const repo = board.repos.find((r) => r.primary) ?? board.repos[0];
  const auto = useAutomation(owner);
  const automation = useSave();
  const update = useUpdateCard(card.ref);
  const config = useUpdateAgentConfig(card.ref);
  const action = useRunAction();
  const { waiting, question } = useQuestion(detail);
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
            hint: t('runnerHint', { agent }),
            action: t('choose'),
            done: runner?.name,
            value: agent + ' · ' + t('home:desk.' + cap.status),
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
          <Link to={editor} title={t('openCard')}>
            {t('order')}
          </Link>
        </h2>
        {[
          [t('agent'), agent, 'Bot'],
          [t('card:kind'), t('board:kind.' + card.kind), 'CodeXml'],
          [t('card:priority'), t('board:priority.' + card.priority), 'ChartNoAxesColumn'],
          ['Repository', repo?.name ?? t('missing'), 'GitBranch'],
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
            {card.ref} ·{' '}
            {waiting ? t('question') : latest ? t('runs:status.' + latest.status) : t('draft')}
          </p>
        )}
        <p>{time(card.created_at) + ' · ' + t('created')}</p>
      </div>
    </section>
  );
  const canStart =
    ready &&
    canEdit &&
    !!runs.data &&
    !runs.data.waiting_for.length &&
    (!owner || !auto.isPending) &&
    !auto.data?.paused &&
    !action.isPending &&
    !runs.error &&
    !auto.error &&
    !runners.error &&
    !update.isPending &&
    !config.isPending;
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
                      setSelection(runner?.id ?? '');
                      setText(card.body);
                      setDialog(s.id);
                    }}
                  >
                    {s.ok ? t('change') : s.action}
                  </button>
                )}
              </div>
            ))}
            <div className="between start">
              <span>
                {auto.data?.paused
                  ? t('runs:paused')
                  : runs.data?.waiting_for.length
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
                    { onSuccess: () => notify(t('requested')) },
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
            <Dialog title={t('project:link')} onClose={close}>
              <Repositories project={board.project} repos={board.repos} onLinked={close} />
            </Dialog>
          )}
          {dialog === 'runner' && (
            <Dialog workspace title={t('assign')} onClose={close}>
              <p>{t('runnerAccess', { project: board.project.name })}</p>
              <label>
                {t('availableRunner')}
                <select value={selection} onChange={(e) => setSelection(e.target.value)}>
                  <option value="">–</option>
                  {runners.data
                    ?.filter((r) => r.status !== 'offline' && cap?.eligible?.includes(r.id))
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} · {agent} · {t('home:desk.' + r.status)}
                      </option>
                    ))}
                </select>
              </label>
              {config.error && <Recovery error={config.error} />}
              <Link className="btn" to="/agents" hash="runners">
                {t('setup')}
              </Link>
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
        <h2>{waiting ? t('asks', { agent }) : !latest ? t('card:body') : t('status')}</h2>
        <p>{question?.body || latest?.result?.summary || card.body || t('emptyBody')}</p>
        {waiting && canEdit ? (
          <>
            <div className="options">
              {question?.body &&
                /google/i.test(question.body) &&
                /mail|login|anmeld/i.test(question.body) && (
                  <>
                    <button className="btn" onClick={() => setText(t('keepGoogle'))}>
                      <Glyph name="Check" size={16} />
                      {t('keep')}
                    </button>
                    <button className="btn" onClick={() => setText(t('onlyMail'))}>
                      <Glyph name="Minus" size={16} />
                      {t('mail')}
                    </button>
                  </>
                )}
            </div>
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
                  { type: 'input', id: waiting.id, text: text.trim() },
                  {
                    onSuccess: () => {
                      notify(t('answerSaved'));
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
          <Link className="flex task-run" to={'/runs/' + latest.id}>
            <AgentIcon executor={latest.executor} />
            <span className="live" />
            {t('activeRun')}
          </Link>
        ) : (
          <Link to={editor} className="btn">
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
export default defineRoute({ path: '/tasks/$slug/$ref', component: TaskPage });
