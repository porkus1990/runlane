import { Split } from './Split.tsx';
import { useQuery } from '@tanstack/react-query';
import { CARD_KINDS, CARD_PRIORITIES, type CardPriority, type CardUpdate } from '@werkbank/shared';
import { useTranslation } from 'react-i18next';
import { CardApprovals } from '../approvals/CardApprovals.tsx';
import { cardQuery, useMoveCard, useUpdateAgentConfig, useUpdateCard } from '../../board/api.ts';
import type { BoardData, CardDetail } from '../../board/types.ts';
import { api, errorText } from '../../lib/api.ts';
import { meQuery } from '../../lib/auth.ts';
import { Button } from '../Button.tsx';
import { Dialog } from '../Dialog.tsx';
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

/** Side panel of a card (PLAN 11.3); it has its own URL. Every field saves on its own. */
export function CardPanel({
  cardRef,
  board,
  onOpen,
  onClose,
}: {
  cardRef: string;
  board: BoardData;
  onOpen: (ref: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation('card');
  const detail = useQuery(cardQuery(cardRef));
  const column = board.columns.find((c) => c.id === detail.data?.card.column_id);
  return (
    <Dialog
      side
      expanded
      heading={
        column && (
          <span className="truncate rounded-control bg-surface-2 px-2 py-1 text-sm font-medium">
            {column.name}
          </span>
        )
      }
      footer={
        detail.data &&
        (board.permissions?.edit || board.permissions?.review || !board.permissions) && (
          <CommentForm detail={detail.data} commentOnly={board.permissions?.edit === false} />
        )
      }
      title={detail.data?.card.ref ?? cardRef.toUpperCase()}
      onClose={onClose}
    >
      {detail.error && (
        <p role="alert" className="text-danger">
          {errorText(t, detail.error)}
        </p>
      )}
      {detail.isPending && <p className="text-muted">{t('common:loading')}</p>}
      {detail.data &&
        (board.permissions?.edit === false ? (
          <ReadOnlyCard detail={detail.data} review={board.permissions.review} />
        ) : (
          <CardBody detail={detail.data} board={board} onOpen={onOpen} />
        ))}
    </Dialog>
  );
}

function ReadOnlyCard({ detail, review }: { detail: CardDetail; review: boolean }) {
  const { t } = useTranslation('card');
  const { card } = detail;
  return (
    <>
      <h2 className="text-xl font-semibold break-words">{card.title}</h2>
      <MarkdownView text={card.body} />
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
      <div className="[&_label]:sr-only">
        <TextField
          className="min-w-0 w-full truncate rounded-control text-xl sm:text-2xl tracking-tight font-bold min-h-11 hover:bg-bg focus:bg-bg"
          label={t('title')}
          value={card.title}
          maxLength={300}
          required
          onSave={(value) => value.trim() && save({ title: value.trim() })}
        />
      </div>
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
          <CardRuns card={card} board={board} review={board.permissions?.review} />
          <div id="ws-description">
            <MarkdownEditor label={t('body')} value={card.body} onSave={(body) => save({ body })} />
          </div>
          <MarkdownEditor
            label={t('acceptance')}
            value={card.acceptance}
            onSave={(acceptance) => save({ acceptance })}
          />
        </section>
        <section className="ws-panel p-4 self-start">
          <h3 className="font-semibold mb-4">{t('workspace:details')}</h3>
          <div className="grid gap-3">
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
      <div id="ws-settings">
        <Section title={t('agent.title')}>
          <AgentSettings
            cardId={card.id}
            code={card.kind === 'code'}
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
      <div>
        <Section title={t('comment.title', { count: detail.comments.length })} open>
          <Comments detail={detail} />
        </Section>
        <Section title={t('history.title')}>
          <History events={detail.events} />
        </Section>
      </div>
      <Button
        variant="secondary"
        className="shrink-0 self-start"
        onClick={() => save({ archived: !card.archived })}
      >
        {card.archived ? t('restore') : t('archive')}
      </Button>
    </>
  );
}
