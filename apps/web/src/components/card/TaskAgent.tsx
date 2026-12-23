import { useTranslation } from 'react-i18next';
import type { ApiCard, BoardData } from '../../board/types.ts';
import { useUpdateAgentConfig } from '../../board/api.ts';
import { ExecutorSelect } from '../models/ExecutorSelect.tsx';
import { FALLBACK_EXECUTOR } from '../models/api.ts';
import { errorText } from '../../lib/api.ts';
import { resolvePermissions } from '../../lib/permissions.ts';

export function TaskAgent({
  card,
  board,
  offline,
  disabled,
  effective,
}: {
  card: ApiCard;
  board: BoardData;
  offline: boolean;
  disabled: boolean;
  effective?: { executor: string; name: string };
}) {
  const { t } = useTranslation('workspace');
  const save = useUpdateAgentConfig(card.ref);
  const defaults = board.project.defaults;
  const config = card.agent_config;
  const rights = resolvePermissions(board.permissions);
  const picker = (
    <ExecutorSelect
      label={t('agent')}
      hideLabel={!!effective}
      value={config.executor ?? ''}
      model={config.model ?? defaults.model}
      inherited={
        (!config.executor && effective?.executor) || defaults.executor || FALLBACK_EXECUTOR
      }
      disabled={disabled || save.isPending}
      owner={rights.admin}
      allowed={rights.manage ? undefined : board.project.defaults.limits?.allowed_executors}
      onChange={(executor, resetModel) =>
        save.mutate({
          executor: executor || null,
          ...(resetModel ? { model: executor && defaults.model ? 'auto' : null } : {}),
        })
      }
    />
  );
  return (
    <div className="editor task-agent">
      {effective ? (
        <div className="agent-choice" title={t('agent') + ' · ' + effective.name}>
          <b aria-hidden="true">{effective.name}</b>
          {picker}
        </div>
      ) : (
        picker
      )}
      {save.error && (
        <p role="alert" className="text-danger">
          {errorText(t, save.error)}
        </p>
      )}
      {offline && !save.isPending && <p className="text-muted">{t('runnerUnavailable')}</p>}
    </div>
  );
}
