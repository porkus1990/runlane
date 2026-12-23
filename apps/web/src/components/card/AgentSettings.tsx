import { useQuery } from '@tanstack/react-query';
import { runnersQuery } from '../../runs/api.ts';
import {
  APPROVAL_LEVELS,
  type AgentConfig,
  type ApprovalLevel,
  type ProjectLimits,
} from '@runlane/shared';
import { useTranslation } from 'react-i18next';
import { LastRunModel } from '../models/LastRunModel.tsx';

import { Select } from '../Select.tsx';
import { ChoiceList } from './ChoiceList.tsx';
import { TextField } from './TextField.tsx';
import { toList } from './values.ts';

/**
 * Every change sends only what changed (`null` removes a setting); the server merges it, so quick
 * changes after each other do not overwrite one another.
 */
export function AgentSettings({
  owner,
  cardId,
  code,
  config,
  limits,
  onSave,
}: {
  owner: boolean;
  cardId?: string;
  code?: boolean;
  config: AgentConfig;
  /** Project bounds that apply to this user (HS-5); missing for lead and owner. */
  limits?: ProjectLimits | undefined;
  onSave: (patch: Record<string, unknown>) => unknown;
}) {
  const { t } = useTranslation('card');
  /** Empty values mean "not set". */
  const cleared = (patch: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(patch).map(([key, value]) => [
        key,
        value === undefined || value === '' || (Array.isArray(value) && value.length === 0)
          ? null
          : value,
      ]),
    );
  const set = (patch: Record<string, unknown>) => onSave(cleared(patch));
  const runners = useQuery({ ...runnersQuery, enabled: owner, refetchInterval: 15000 });
  const selector = config.runner_selector ?? {};
  const setRunner = (patch: Record<string, unknown>) => onSave({ runner_selector: cleared(patch) });
  const bound = (max: number | undefined) =>
    max === undefined ? undefined : t('agent.projectLimit', { max });
  const positive = (value: string) => (Number(value) > 0 ? Number(value) : undefined);

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {config.executor && !config.executor.includes(',') && runners.data && (
        <p className="text-sm text-muted sm:col-span-2">
          {runners.data
            .filter(
              (r) =>
                (!selector.runner_id || r.id === selector.runner_id) &&
                r.status !== 'offline' &&
                r.capabilities.executors.includes(config.executor!) &&
                selector.labels?.every((l) => r.capabilities.labels.includes(l)) !== false,
            )
            .map((r) => r.name + ' · ' + t('home:desk.' + r.status))
            .join(', ') || t('home:desk.unavailable')}
        </p>
      )}
      <Select
        label={t('agent.profile')}
        value={config.profile ?? ''}
        onChange={(e) => set({ profile: e.target.value })}
      >
        <option value="">{t('agent.default')}</option>
        {['developer', 'reviewer', 'designer', 'tester'].map((id) => (
          <option key={id} value={id}>
            {t('agent.profiles.' + id)}
          </option>
        ))}
      </Select>
      {code && (
        <div className="flex flex-col gap-1">
          <Select
            label={t('agent.review')}
            value={config.review_after_success ?? ''}
            onChange={(e) => set({ review_after_success: e.target.value })}
          >
            <option value="">{t('agent.noReview')}</option>
            {['claude-code', 'agent-sdk'].map((id) => (
              <option
                key={id}
                value={id}
                disabled={
                  !runners.data?.some(
                    (r) =>
                      r.status !== 'offline' &&
                      (!selector.runner_id || r.id === selector.runner_id) &&
                      r.capabilities.executors.includes(id),
                  )
                }
              >
                {t('agent.names.' + id)}
              </option>
            ))}
          </Select>
          {config.review_after_success && (
            <small className="text-muted">{t('agent.reviewCost')}</small>
          )}
        </div>
      )}
      <div className="flex min-w-0 flex-col gap-1.5">
        {cardId && <LastRunModel cardId={cardId} />}
      </div>
      <Select
        label={t('agent.approval')}
        value={config.approval_level ?? ''}
        onChange={(e) => set({ approval_level: e.target.value as ApprovalLevel | '' })}
      >
        <option value="">{t('agent.default')}</option>
        {APPROVAL_LEVELS.map((level) => (
          <option key={level} value={level}>
            {t(`board:approval.${level}`)}
          </option>
        ))}
      </Select>
      {limits?.allowed_tools ? (
        <ChoiceList
          label={t('agent.tools')}
          hint={t('agent.allowedHint')}
          allowed={limits.allowed_tools}
          value={config.tools ?? []}
          onChange={(tools) => set({ tools })}
        />
      ) : (
        <TextField
          draftKey={cardId && cardId + ':tools'}
          label={t('agent.tools')}
          hint={t('agent.toolsHint')}
          value={config.tools?.join(', ') ?? ''}
          onSave={(value) => set({ tools: toList(value) })}
        />
      )}
      <Select
        label={t('agent.runner')}
        value={selector.runner_id ?? ''}
        onChange={(e) => setRunner({ runner_id: e.target.value })}
        disabled={!!limits?.allowed_runner_labels}
      >
        <option value="">{t('agent.autoRunner')}</option>
        {selector.runner_id && !runners.data?.some((r) => r.id === selector.runner_id) && (
          <option disabled value={selector.runner_id}>
            {selector.runner_id}
          </option>
        )}
        {runners.data?.map((r) => {
          const ok = !config.executor || r.capabilities.executors.includes(config.executor);
          return (
            <option value={r.id} key={r.id} disabled={!ok || r.status === 'offline'}>
              {r.name} · {r.capabilities.os} ·{' '}
              {ok ? t('home:desk.' + r.status) : t('agent.unsupported')}
            </option>
          );
        })}
      </Select>
      {limits?.allowed_runner_labels ? (
        <ChoiceList
          label={t('agent.runnerLabels')}
          hint={t('agent.allowedHint')}
          allowed={limits.allowed_runner_labels}
          value={selector.labels ?? []}
          onChange={(labels) => setRunner({ labels })}
        />
      ) : (
        <TextField
          draftKey={cardId && cardId + ':runner_labels'}
          label={t('agent.runnerLabels')}
          hint={t('agent.commaHint')}
          value={selector.labels?.join(', ') ?? ''}
          onSave={(value) => setRunner({ labels: toList(value) })}
        />
      )}
      <TextField
        draftKey={cardId && cardId + ':max_runtime'}
        label={t('agent.maxRuntime')}
        hint={bound(limits?.max_runtime_min)}
        type="number"
        min={1}
        max={limits?.max_runtime_min}
        value={config.max_runtime_min?.toString() ?? ''}
        onSave={(value) => set({ max_runtime_min: positive(value) && Math.ceil(Number(value)) })}
      />
      <TextField
        draftKey={cardId && cardId + ':max_cost'}
        label={t('agent.maxCost')}
        hint={bound(limits?.max_cost_usd)}
        type="number"
        min={0}
        max={limits?.max_cost_usd}
        step="0.5"
        value={config.max_cost_usd?.toString() ?? ''}
        onSave={(value) => set({ max_cost_usd: positive(value) })}
      />
    </div>
  );
}
