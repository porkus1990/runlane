import { useTranslation } from 'react-i18next';
import type { ApiCard, BoardData } from '../../board/types.ts';
import { useUpdateAgentConfig } from '../../board/api.ts';
import { ExecutorSelect } from '../models/ExecutorSelect.tsx';
import { FALLBACK_EXECUTOR } from '../models/api.ts';
import { errorText } from '../../lib/api.ts';

export function TaskAgent({
  card,
  board,
  offline,
  disabled,
  compact = false,
}: {
  card: ApiCard;
  board: BoardData;
  offline: boolean;
  disabled: boolean;
  compact?: boolean;
}) {
  const { t } = useTranslation('workspace');
  const save = useUpdateAgentConfig(card.ref);
  const defaults = board.project.defaults;
  const config = card.agent_config;
  return (
    <div className="editor task-agent">
      <ExecutorSelect
        label={t('agent')}
        hideLabel={compact}
        value={config.executor ?? ''}
        model={config.model ?? defaults.model}
        inherited={defaults.executor ?? FALLBACK_EXECUTOR}
        disabled={disabled || save.isPending}
        owner={!board.permissions}
        onChange={(executor, resetModel) =>
          save.mutate({
            executor: executor || null,
            ...(resetModel ? { model: executor && defaults.model ? 'auto' : null } : {}),
          })
        }
      />
      {save.error && (
        <p role="alert" className="text-danger">
          {errorText(t, save.error)}
        </p>
      )}
      {offline && !save.isPending && <p className="text-muted">{t('runnerUnavailable')}</p>}
    </div>
  );
}
