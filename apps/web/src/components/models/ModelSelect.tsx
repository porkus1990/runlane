import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Select } from '../Select.tsx';
import { FALLBACK_EXECUTOR, modelsQuery } from './api.ts';

/** Empty means inherited (column, project, workspace), `auto` follows the rule table. */
export function ModelSelect({
  owner = true,
  disabled = false,
  hideLabel = false,
  label,
  executor,
  value,
  onChange,
  allowed,
}: {
  owner?: boolean;
  disabled?: boolean;
  hideLabel?: boolean;
  label: string;
  executor?: string | undefined;
  value: string;
  onChange: (next: string) => void;
  /** Project bound (HS-5): only these names can be chosen. */
  allowed?: string[] | undefined;
}) {
  const { t } = useTranslation('models');
  const { data } = useQuery({ ...modelsQuery, enabled: owner });
  const list = data?.executors[executor || FALLBACK_EXECUTOR]?.models ?? [];
  // A stored name that is not in the list stays selectable.
  const options = value && value !== 'auto' && !list.includes(value) ? [value, ...list] : list;
  return (
    <Select
      disabled={disabled}
      hideLabel={hideLabel}
      label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{t('select.inherit')}</option>
      <option value="auto" disabled={!!allowed && !allowed.includes('auto')}>
        {t('select.auto')}
      </option>
      {options.map((model) => (
        <option
          key={model}
          value={model}
          disabled={!!allowed && !allowed.includes(model) && model !== value}
          hidden={!!allowed && !allowed.includes(model) && model !== value}
        >
          {model}
        </option>
      ))}
    </Select>
  );
}
