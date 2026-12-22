import { Split } from './Split.tsx';
import { useQuery } from '@tanstack/react-query';
import { CARD_KINDS, CARD_PRIORITIES, type CardPriority, type CardUpdate } from '@werkbank/shared';
import { useTranslation } from 'react-i18next';
import { CardApprovals } from '../approvals/CardApprovals.tsx';
import { useMoveCard, useUpdateAgentConfig, useUpdateCard } from '../../board/api.ts';
import type { BoardData, CardDetail } from '../../board/types.ts';
import { api, errorText } from '../../lib/api.ts';
import { meQuery } from '../../lib/auth.ts';
import { Button } from '../Button.tsx';
import { TaskAgent } from './TaskAgent.tsx';
import { cardRunsQuery } from '../../runs/api.ts';
import { isFinalStatus } from '@werkbank/shared';
import { MarkdownEditor } from '../MarkdownEditor.tsx';
import { PluginSlot } from '../plugins/PluginSlot.tsx';
import { pluginsQuery, type PluginView } from '../plugins/types.ts';
import { Select } from '../Select.tsx';
import { AgentSettings } from './AgentSettings.tsx';
import { CardRuns } from './CardRuns.tsx';
import { Link } from '@tanstack/react-router';
import { MarkdownView } from '../MarkdownEditor.tsx';
import { Comments, CommentForm } from './Comments.tsx';
import { useQuestion } from './useQuestion.ts';
import { Dependencies } from './Dependencies.tsx';
import { History } from './History.tsx';
import { NewProjectFields } from './NewProjectFields.tsx';
import { ScheduleFields } from './ScheduleFields.tsx';
import { Section } from './Section.tsx';
import { TextField } from './TextField.tsx';
import {
  fromKindValue,
  fromLocalInput,
  pluginKinds,
  toKindValue,
  toList,
  toLocalInput,
} from './values.ts';

export function TaskEditor({
  detail,
  board,
  onOpen,
}: {
  detail: CardDetail;
  board: BoardData;
  onOpen: (ref: string) => void;
}) {
  const { t } = useTranslation('workspace');
  return (
    <section className="editor task-editor" aria-label={t('order')}>
      {board.permissions?.edit === false ? (
        <ReadOnlyCard detail={detail} review={board.permissions.review} />
      ) : (
        <CardBody detail={detail} board={board} onOpen={onOpen} />
      )}
      {(!board.permissions || board.permissions.edit || board.permissions.review) && (
        <CommentForm detail={detail} commentOnly={board.permissions?.edit === false} />
      )}
    </section>
  );
}

function ReadOnlyCard({ detail, review }: { detail: CardDetail; review: boolean }) {
  const { t } = useTranslation('card');
  const { card } = detail;
  return (
    <>
      <div className="ws-panel task-block">
        <h2>{t('body')}</h2>
        <MarkdownView text={card.body} />
      </div>
      {card.acceptance && (
        <Section title={t('acceptance')} open>
          <MarkdownView text={card.acceptance} />
        </Section>
      )}
      <CardApprovals cardRef={card.ref} />
      <CardRuns card={card} readOnly review={review} />
      <Section title={t('comment.title', { count: detail.comments.length })} open>
        <Comments detail={detail} />
      </Section>
      <Section title={t('history.title')}>
        <History events={detail.events} />
      </Section>
    </>
  );
}

function CardBody({
  detail,
  board,
  onOpen,
}: {
  detail: CardDetail;
  board: BoardData;
  onOpen: (ref: string) => void;
}) {
  const { t } = useTranslation('card');
  const { card } = detail;
  const { waiting, question } = useQuestion(detail);
  const me = useQuery(meQuery);
  const update = useUpdateCard(card.ref);
  const agent = useUpdateAgentConfig(card.ref);
  const runs = useQuery(cardRunsQuery(card.ref));
  const latest = runs.data?.runs.at(-1);
  const move = useMoveCard(board.project.slug);
  const plugins = useQuery({
    ...pluginsQuery,
    enabled: !board.permissions,
    queryFn: () => api<{ plugins: PluginView[] }>('/plugins'),
  });
  const kinds = pluginKinds(plugins.data?.plugins ?? []);
  // A kind whose plugin is gone or disabled must still show as the card's value.
  const missingKind =
    card.custom_kind && !kinds.some((kind) => kind.id === card.custom_kind)
      ? card.custom_kind
      : null;
  // Remounts the schedule form after someone else changed it.
  const scheduleKey = JSON.stringify(card.schedule);

  const save = (patch: CardUpdate) => update.mutate(patch);
  const user = me.data ? `user:${me.data.id}` : null;
  const error = update.error ?? agent.error ?? move.error;

  return (
    <>
      {card.archived && <p className="rounded-control bg-surface-2 p-3">{t('archived')}</p>}
      {error && (
        <p role="alert" className="text-danger">
          {errorText(t, error)}
        </p>
      )}
      {(waiting || question) && (
        <section
          aria-label={t('comment.question')}
          className="flex flex-col gap-3 rounded-panel border border-warning/40 bg-[var(--attention)] p-4"
        >
          <h3 className="font-semibold">{t('comment.question')}</h3>
          {question && <MarkdownView text={question.body} />}
          <div className="flex flex-wrap items-center gap-3">
            <Button
              className="brand"
              onClick={() => document.getElementById('card-message')?.focus()}
            >
              {t('comment.write')}
            </Button>
            {waiting && (
              <Link className="tool text-sm" to={`/runs/${waiting.id}`}>
                {t('comment.run')}
              </Link>
            )}
          </div>
        </section>
      )}
      <CardApprovals cardRef={card.ref} />
      <div className="ws-editor">
        <section className="flex min-w-0 flex-col gap-4">
          <div className="ws-panel task-block" id="ws-description">
            <MarkdownEditor label={t('body')} value={card.body} onSave={(body) => save({ body })} />
            <MarkdownEditor
              label={t('acceptance')}
              value={card.acceptance}
              onSave={(acceptance) => save({ acceptance })}
            />
          </div>
          <div className="ws-panel task-block">
            <CardRuns card={card} board={board} review={board.permissions?.review} />
          </div>
        </section>
        <section className="ws-panel task-block self-start">
          <h2>{t('workspace:order')}</h2>
          <div className="grid gap-3">
            <TaskAgent
              board={board}
              card={card}
              disabled={card.archived || !runs.data || (!!latest && !isFinalStatus(latest.status))}
              offline={runs.data?.capacity?.status === 'offline'}
            />

            <Select
              label={t('column')}
              value={card.column_id}
              disabled={card.archived}
              onChange={(e) =>
                move.mutate({
                  card,
                  target: { column_id: e.target.value, after_id: null, before_id: null },
                })
              }
            >
              {board.columns.map((column) => (
                <option key={column.id} value={column.id}>
                  {column.name}
                </option>
              ))}
            </Select>
            <Select
              label={t('priority')}
              value={card.priority}
              onChange={(e) => save({ priority: e.target.value as CardPriority })}
            >
              {CARD_PRIORITIES.map((value) => (
                <option key={value} value={value}>
                  {t(`board:priority.${value}`)}
                </option>
              ))}
            </Select>
            <Select
              label={t('kind')}
              value={toKindValue(card)}
              onChange={(e) => save(fromKindValue(e.target.value))}
            >
              {CARD_KINDS.map((value) => (
                <option key={value} value={value}>
                  {t(`board:kind.${value}`)}
                </option>
              ))}
              {kinds.map((kind) => (
                <option key={kind.id} value={toKindValue({ kind: 'custom', custom_kind: kind.id })}>
                  {kind.label}
                </option>
              ))}
              {missingKind && (
                <option value={toKindValue(card)}>
                  {t('kindUnavailable', { id: missingKind })}
                </option>
              )}
            </Select>
            <Select
              label={t('assignee')}
              value={card.assignee ?? ''}
              onChange={(e) => save({ assignee: e.target.value || null })}
            >
              <option value="">{t('nobody')}</option>
              <option value="agent:default">{t('actor.agent')}</option>
              {user && <option value={user}>{t('me')}</option>}
              {card.assignee && card.assignee !== 'agent:default' && card.assignee !== user && (
                <option value={card.assignee}>{card.assignee}</option>
              )}
            </Select>
            <TextField
              label={t('labels')}
              placeholder={t('labelsHint')}
              value={card.labels.join(', ')}
              onSave={(value) => save({ labels: toList(value) })}
            />
            <div className="min-w-0">
              <TextField
                label={t('due')}
                type="datetime-local"
                value={card.due_at ? toLocalInput(card.due_at) : ''}
                onSave={(value) => save({ due_at: fromLocalInput(value) })}
              />
            </div>
          </div>
        </section>
      </div>
      <p className="text-sm text-muted">{t(`kindHint.${card.kind}`)}</p>
      {card.kind === 'new_project' && (
        <NewProjectFields fields={card.fields} onSave={(fields) => save({ fields })} />
      )}
      <div className="ws-panel task-block">
        <Section title={t('agent.title')}>
          <AgentSettings
            owner={!board.permissions}
            cardId={card.id}
            code={card.kind === 'code'}
            inherited={board.project.defaults.executor}
            config={card.agent_config}
            onSave={(patch) => agent.mutate(patch)}
          />
        </Section>
        <Section title={t('schedule.title')} open={card.schedule !== null}>
          <ScheduleFields
            key={scheduleKey}
            schedule={card.schedule}
            onSave={(schedule) => save({ schedule })}
          />
        </Section>
        <Split board={board} card={card} />
        <Section title={t('depends.title')} open={card.depends_on.length > 0}>
          <Dependencies
            detail={detail}
            board={board}
            onSave={(depends_on) => save({ depends_on })}
            onOpen={onOpen}
          />
        </Section>
      </div>

      {!board.permissions && (
        <PluginSlot slot="card-panel" kind={card.custom_kind} context={{ card_id: card.id }} />
      )}
      <div className="ws-panel task-block">
        <Section title={t('comment.title', { count: detail.comments.length })} open>
          <Comments detail={detail} />
        </Section>
        <Section title={t('history.title')}>
          <History events={detail.events} />
        </Section>
      </div>
      <Button
        variant="secondary"
        className="shrink-0 justify-self-start"
        onClick={() => save({ archived: !card.archived })}
      >
        {card.archived ? t('restore') : t('archive')}
      </Button>
    </>
  );
}
