import { useConfirmedComplete } from '../../automation/state/confirmComplete.ts';
import { useQuery, useIsMutating } from '@tanstack/react-query';
import {
  cardRepository,
  CARD_KINDS,
  CARD_PRIORITIES,
  isFinalStatus,
  type CardPriority,
  type CardUpdate,
} from '@runlane/shared';
import { useTranslation } from 'react-i18next';
import type { ReactNode } from 'react';
import { useMoveCard, useUpdateAgentConfig } from '../../board/api.ts';
import { cardRunsQuery } from '../../runs/api.ts';
import { meQuery } from '../../lib/auth.ts';
import { assignedUser, peopleQuery } from '../../board/people.ts';
import { api } from '../../lib/api.ts';
import type { ApiCard, BoardData } from '../../board/types.ts';
import { Glyph, initials, Mark } from '../Glyph.tsx';
import { Recovery } from '../Recovery.tsx';
import { resolvePermissions } from '../../lib/permissions.ts';
import { displayUser } from '../../lib/deleted-user.ts';
import { Select } from '../Select.tsx';
import { pluginsQuery, type PluginView } from '../plugins/types.ts';
import { ModelSelect } from '../models/ModelSelect.tsx';
import { FALLBACK_EXECUTOR } from '../models/api.ts';
import { TaskAgent } from './TaskAgent.tsx';
import { DueField } from './DueField.tsx';
import { TextField } from './TextField.tsx';
import { toList, fromKindValue, toKindValue, pluginKinds } from './values.ts';

function Property({
  label,
  icon,
  value,
  children,
  className = '',
}: {
  label: string;
  icon: string;
  value: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={'tk-row ' + className}>
      <span className="tk-key">
        <Glyph name={icon} size={16} />
        {label}
      </span>
      <div className="tk-choice">
        <span className="tk-value">
          {value}
          {children && <Glyph name="ChevronDown" size={14} />}
        </span>
        {children}
      </div>
    </div>
  );
}

export function TaskProperties({
  managed = false,
  card,
  board,
  save,
}: {
  managed?: boolean;
  card: ApiCard;
  board: BoardData;
  save: (patch: CardUpdate, base?: CardUpdate) => Promise<unknown>;
}) {
  const { t } = useTranslation('card');
  const me = useQuery(meQuery).data;
  const runs = useQuery(cardRunsQuery(card.ref)).data;
  const latest = runs?.runs.at(-1);
  const move = useMoveCard(board.project.slug, useConfirmedComplete());
  const agent = useUpdateAgentConfig(card.ref);
  const saving = useIsMutating({ mutationKey: ['agent-config', card.ref] }) > 0;
  const rights = resolvePermissions(board.permissions);
  const readOnly = !rights.edit;
  const limits = rights.manage ? undefined : (board.project.defaults.limits ?? undefined);
  const active = latest && !isFinalStatus(latest.status);
  const locked = readOnly || card.archived || !!active;
  const config = card.agent_config;
  const executor =
    (active ? latest.executor : config.executor) ??
    runs?.capacity?.executor ??
    board.project.defaults.executor ??
    FALLBACK_EXECUTOR;
  const name =
    executor === 'codex-cli'
      ? t('drawer.codex')
      : t('agent.names.' + executor, { defaultValue: executor });
  const model = config.model ?? board.project.defaults.model;
  const repo = cardRepository(card, board.repos);
  const plugins = useQuery({
    ...pluginsQuery,
    enabled: rights.admin,
    queryFn: () => api<{ plugins: PluginView[] }>('/plugins'),
  });
  const kinds = pluginKinds(plugins.data?.plugins ?? []);
  const custom = kinds.find((k) => k.id === card.custom_kind);
  const kind =
    custom?.label ??
    (card.custom_kind
      ? t('kindUnavailable', { id: card.custom_kind })
      : t('board:kind.' + card.kind));
  const user = me ? 'user:' + me.id : null;
  const people = useQuery(peopleQuery(board.project.id)).data?.people;
  const assigned = assignedUser(card.assignee);
  const person = people?.find((p) => p.id === assigned);
  const owner = !card.assignee
    ? t('nobody')
    : card.assignee === user && me
      ? me.name
      : card.assignee === 'agent:default'
        ? t('actor.agent')
        : (person?.name ??
          (assigned && people ? t('assigneeWithoutAccess') : displayUser(t, card.assignee)));
  return (
    <aside className="tk-details" aria-label={t('workspace:order')}>
      <h2>{t('workspace:order')}</h2>
      <div className="tk-agents">
        <Property
          label={t('workspace:agent')}
          icon="Bot"
          className="tk-agent"
          value={
            <>
              {executor === 'claude-code' || executor === 'agent-sdk' ? (
                <Mark name="claude" color="var(--logo-claude)" size={17} />
              ) : (
                <Glyph name="SquareTerminal" size={16} />
              )}
              <span>{name}</span>
            </>
          }
        >
          {!locked && (
            <TaskAgent
              board={board}
              card={card}
              offline={false}
              disabled={!runs || saving}
              effective={{ executor, name }}
            />
          )}
        </Property>
        <Property
          label={t('agent.model')}
          icon="Sparkles"
          value={
            <span>
              {!model || model === 'auto'
                ? [t('drawer.auto'), runs?.cost?.model_selection?.model].filter(Boolean).join(' · ')
                : model}
            </span>
          }
        >
          {!locked && (
            <ModelSelect
              hideLabel
              disabled={!runs || saving}
              owner={rights.admin}
              allowed={limits?.allowed_models}
              label={t('agent.model')}
              executor={executor}
              value={config.model ?? ''}
              onChange={(model) => agent.mutate({ model: model || null })}
            />
          )}
        </Property>
      </div>
      <div className="tk-props">
        {agent.error && <Recovery error={agent.error} />}
        {move.error && <Recovery error={move.error} />}
        <Property
          className="tk-repo"
          label="Repository"
          icon="GitBranch"
          value={
            <>
              {repo?.provider === 'github' && <Mark name="github" color="var(--text)" size={16} />}
              <span>
                {repo?.name ??
                  (board.repos.length ? t('workspace:select') : t('workspace:missing'))}
              </span>
            </>
          }
        >
          {!locked &&
            card.kind === 'code' &&
            card.pr?.state !== 'open' &&
            (board.repos.length > 1 || config.repo_id) && (
              <Select
                hideLabel
                label="Repository"
                disabled={saving || !runs}
                value={config.repo_id ?? ''}
                onChange={(e) => agent.mutate({ repo_id: e.target.value || null })}
              >
                {config.repo_id && !repo && (
                  <option disabled value={config.repo_id}>
                    {t('workspace:repoMissing')}
                  </option>
                )}
                <option value="">
                  {t('drawer.auto')} ·{' '}
                  {cardRepository({ ...card, agent_config: {} }, board.repos)?.name ??
                    t('workspace:missing')}
                </option>
                {board.repos.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.owner ? r.owner + '/' : ''}
                    {r.name}
                  </option>
                ))}
              </Select>
            )}
        </Property>
        <hr />
        <Property
          label={t('column')}
          icon="Columns3"
          value={
            <>
              <i className="tk-dot" />
              <span>{board.columns.find((c) => c.id === card.column_id)?.name}</span>
            </>
          }
        >
          {!managed && !readOnly && !card.archived && (
            <Select
              hideLabel
              label={t('column')}
              value={card.column_id}
              onChange={(e) =>
                move.mutate({
                  card,
                  target: { column_id: e.target.value, after_id: null, before_id: null },
                })
              }
            >
              {board.columns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          )}
        </Property>
        <Property label={t('kind')} icon="CodeXml" value={<span>{kind}</span>}>
          {!readOnly && (
            <Select
              hideLabel
              label={t('kind')}
              value={toKindValue(card)}
              onChange={(e) => void save(fromKindValue(e.target.value)).catch(() => undefined)}
            >
              {CARD_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t('board:kind.' + k)}
                </option>
              ))}
              {kinds.map((k) => (
                <option key={k.id} value={toKindValue({ kind: 'custom', custom_kind: k.id })}>
                  {k.label}
                </option>
              ))}
              {card.custom_kind && !custom && <option value={toKindValue(card)}>{kind}</option>}
            </Select>
          )}
        </Property>
        <Property
          label={t('priority')}
          icon="ChartNoAxesColumn"
          value={
            <>
              <span className={'tk-priority ' + card.priority}>
                <i />
                <i />
                <i />
              </span>
              {t('board:priority.' + card.priority)}
            </>
          }
        >
          {!readOnly && (
            <Select
              hideLabel
              label={t('priority')}
              value={card.priority}
              onChange={(e) =>
                void save({ priority: e.target.value as CardPriority }).catch(() => undefined)
              }
            >
              {CARD_PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {t('board:priority.' + p)}
                </option>
              ))}
            </Select>
          )}
        </Property>
        <Property
          label={t('assignee')}
          icon="User"
          value={
            <>
              {card.assignee && <span className="tk-avatar">{initials(owner)}</span>}
              <span>{owner}</span>
            </>
          }
        >
          {!readOnly && (
            <Select
              hideLabel
              label={t('assignee')}
              value={card.assignee ?? ''}
              onChange={(e) =>
                void save({ assignee: e.target.value || null }).catch(() => undefined)
              }
            >
              <option value="">{t('nobody')}</option>
              <option value="agent:default">{t('actor.agent')}</option>
              {user && <option value={user}>{t('me')}</option>}
              {people
                ?.filter((p) => p.id !== me?.id)
                .map((p) => (
                  <option key={p.id} value={'user:' + p.id}>
                    {p.name}
                  </option>
                ))}
              {card.assignee &&
                card.assignee !== 'agent:default' &&
                card.assignee !== user &&
                !person && <option value={card.assignee}>{owner}</option>}
            </Select>
          )}
        </Property>
        <DueField card={card} save={save} readOnly={readOnly} />
        <hr />
        <div className="tk-labels">
          <span className="tk-key">
            <Glyph name="Tag" size={16} />
            {t('labels')}
          </span>
          <div className="tk-tags">
            {card.labels.length
              ? card.labels.map((label) => <span key={label}>{label}</span>)
              : t('drawer.noLabels')}
          </div>
          {!readOnly && (
            <TextField
              draftKey={card.id + ':labels'}
              label={t('labels')}
              placeholder={t('labelsHint')}
              value={card.labels.join(', ')}
              onSave={(value, base) => save({ labels: toList(value) }, { labels: toList(base) })}
            />
          )}
        </div>
      </div>
    </aside>
  );
}
