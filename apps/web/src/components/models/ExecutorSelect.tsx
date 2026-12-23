import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { runnersQuery } from '../../runs/api.ts';
import { Select } from '../Select.tsx';
import { modelsQuery } from './api.ts';

export function ExecutorSelect({
  label,
  value,
  model,
  onChange,
  hideLabel = false,
  disabled = false,
  inherited,
  owner = true,
  allowed,
}: {
  hideLabel?: boolean;
  disabled?: boolean;
  inherited?: string | undefined;
  owner?: boolean;
  label: string;
  value: string;
  model: string | undefined;
  onChange: (executor: string, resetModel: boolean) => void;
  /** Project bound (HS-5): only these can be chosen; a stored other value stays visible. */
  allowed?: string[] | undefined;
}) {
  const { t } = useTranslation('card');
  const runners = useQuery({ ...runnersQuery, enabled: owner });
  const models = useQuery({ ...modelsQuery, enabled: owner });
  const available = new Set(
    runners.data?.filter((r) => r.status !== 'offline').flatMap((r) => r.capabilities.executors),
  );
  const catalog = new Set([
    ...Object.keys(models.data?.executors ?? {}),
    'claude-code',
    'codex-cli',
  ]);
  const others = [...catalog].filter((id) => !available.has(id));
  const invalid = value.includes(',');
  const permitted = (id: string) => !allowed || allowed.includes(id);
  const option = (id: string) => (
    <option
      key={id}
      value={id}
      disabled={!permitted(id) && id !== value}
      hidden={!permitted(id) && id !== value}
    >
      {hideLabel && id === 'codex-cli'
        ? t('drawer.codex')
        : t(`agent.names.${id}`, { defaultValue: id })}
    </option>
  );
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Select
        label={label}
        hideLabel={hideLabel}
        disabled={disabled}
        value={value}
        onChange={(event) => {
          const next = event.target.value;
          const keep =
            !model ||
            model === 'auto' ||
            models.data?.executors[next || inherited || '']?.models.includes(model);
          onChange(next, !keep);
        }}
      >
        <option value="">
          {inherited
            ? t('agent.inherit', {
                name: t('agent.names.' + inherited, { defaultValue: inherited }),
              })
            : t('agent.default')}
        </option>
        {value && !available.has(value) && !others.includes(value) && (
          <option disabled value={value}>
            {invalid ? t('agent.invalid') : value}
          </option>
        )}
        {[...available].map(option)}
        {owner && !!others.length ? (
          <optgroup label={t('agent.other')}>{others.map(option)}</optgroup>
        ) : (
          others.map(option)
        )}
      </Select>
      {invalid && (
        <p role="alert" className="text-sm text-warning">
          {t('agent.executorHint')}
        </p>
      )}
    </div>
  );
}
