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
}: {
  label: string;
  value: string;
  model: string | undefined;
  onChange: (executor: string, resetModel: boolean) => void;
}) {
  const { t } = useTranslation('card');
  const runners = useQuery(runnersQuery);
  const models = useQuery(modelsQuery);
  const available = new Set(
    runners.data?.filter((r) => r.status !== 'offline').flatMap((r) => r.capabilities.executors),
  );
  const others = Object.keys(models.data?.executors ?? {}).filter((id) => !available.has(id));
  const invalid = value.includes(',');
  const option = (id: string) => (
    <option key={id} value={id}>
      {t(`agent.names.${id}`, { defaultValue: id })}
    </option>
  );
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Select
        label={label}
        value={value}
        onChange={(event) => {
          const next = event.target.value;
          const keep =
            !model || model === 'auto' || models.data?.executors[next]?.models.includes(model);
          onChange(next, !keep);
        }}
      >
        <option value="">{t('agent.default')}</option>
        {value && !available.has(value) && !others.includes(value) && (
          <option disabled value={value}>
            {invalid ? t('agent.invalid') : value}
          </option>
        )}
        {[...available].map(option)}
        {!!others.length && <optgroup label={t('agent.other')}>{others.map(option)}</optgroup>}
      </Select>
      {invalid && (
        <p role="alert" className="text-sm text-warning">
          {t('agent.executorHint')}
        </p>
      )}
    </div>
  );
}
