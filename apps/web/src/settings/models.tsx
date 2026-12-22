import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ModelReport } from '../components/ModelReport.tsx';
import { CARD_KINDS } from '@werkbank/shared';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import {
  modelsQuery,
  TIERS,
  type ExecutorModels,
  type ModelConfig,
  type ModelRule,
  type Tier,
} from '../components/models/api.ts';
import { Select } from '../components/Select.tsx';
import { api, errorText } from '../lib/api.ts';

const names = (value: string) => value.split(',').map((name) => name.trim());

/** Trims the list and drops tiers that no longer name one of its models. */
function cleanEntry(entry: ExecutorModels): ExecutorModels {
  const models = [...new Set(entry.models.filter(Boolean))];
  const keep = (name: string) => (models.includes(name) ? name : '');
  return {
    models,
    small: keep(entry.small),
    default: keep(entry.default),
    strong: keep(entry.strong),
  };
}

/** Leaves out empty conditions. */
function cleanRule({ kinds, label, min_chars, tier }: ModelRule): ModelRule {
  return {
    ...(kinds?.length ? { kinds } : {}),
    ...(label?.trim() ? { label: label.trim() } : {}),
    ...(min_chars === undefined ? {} : { min_chars }),
    tier,
  };
}

function Rule({
  rule,
  number,
  onChange,
  onUp,
  onRemove,
}: {
  rule: ModelRule;
  number: number;
  onChange: (next: ModelRule) => void;
  onUp: () => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation('models');
  return (
    <fieldset className="flex flex-col gap-2 rounded-control border border-border p-3">
      <legend className="px-1 text-sm font-medium">{t('rules.rule', { number })}</legend>
      <span className="text-sm">{t('rules.kinds')}</span>
      <div className="flex flex-wrap gap-x-4">
        {CARD_KINDS.map((kind) => (
          <label key={kind} className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              className="size-5"
              checked={rule.kinds?.includes(kind) ?? false}
              onChange={(e) =>
                onChange({
                  ...rule,
                  kinds: CARD_KINDS.filter((k) =>
                    k === kind ? e.target.checked : rule.kinds?.includes(k),
                  ),
                })
              }
            />
            {t(`board:kind.${kind}`)}
          </label>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field
          label={t('rules.label')}
          value={rule.label ?? ''}
          maxLength={50}
          onChange={(e) => onChange({ ...rule, label: e.target.value })}
        />
        <Field
          label={t('rules.minChars')}
          type="number"
          min={0}
          step={1}
          value={rule.min_chars?.toString() ?? ''}
          onChange={(e) => {
            const { min_chars: _old, ...rest } = rule;
            onChange(e.target.value ? { ...rest, min_chars: Number(e.target.value) } : rest);
          }}
        />
        <Select
          label={t('rules.tier')}
          value={rule.tier}
          onChange={(e) => onChange({ ...rule, tier: e.target.value as Tier })}
        >
          {TIERS.map((tier) => (
            <option key={tier} value={tier}>
              {t(`tier.${tier}`)}
            </option>
          ))}
        </Select>
      </div>
      <div className="flex flex-wrap gap-2">
        {number > 1 && (
          <Button variant="ghost" onClick={onUp}>
            {t('rules.up', { number })}
          </Button>
        )}
        <Button variant="ghost" onClick={onRemove}>
          {t('rules.remove', { number })}
        </Button>
      </div>
    </fieldset>
  );
}

function Executor({
  id,
  entry,
  onChange,
}: {
  id: string;
  entry: ExecutorModels;
  onChange: (next: ExecutorModels) => void;
}) {
  const { t } = useTranslation('models');
  return (
    <fieldset className="flex flex-col gap-3 rounded-control border border-border p-3">
      <legend className="px-1 text-sm font-medium">{id}</legend>
      <Field
        label={t('executors.list')}
        hint={t('executors.listHint')}
        value={entry.models.join(', ')}
        onChange={(e) => onChange({ ...entry, models: names(e.target.value) })}
      />
      <div className="grid gap-3 sm:grid-cols-3">
        {TIERS.map((tier) => (
          <Select
            key={tier}
            label={t(`tier.${tier}`)}
            value={entry[tier]}
            onChange={(e) => onChange({ ...entry, [tier]: e.target.value })}
          >
            <option value="">{t('executorDefault')}</option>
            {entry.models.filter(Boolean).map((model) => (
              <option key={model} value={model}>
                {model}
              </option>
            ))}
          </Select>
        ))}
      </div>
    </fieldset>
  );
}

function Form({ initial }: { initial: ModelConfig }) {
  const { t } = useTranslation('models');
  const client = useQueryClient();
  const [config, setConfig] = useState(initial);
  const save = useMutation({
    mutationFn: (body: Partial<ModelConfig>) =>
      api<ModelConfig>('/models', { method: 'PUT', body }),
    onSuccess: (saved) => {
      setConfig(saved);
      client.setQueryData(modelsQuery.queryKey, saved);
    },
  });
  const setRules = (rules: ModelRule[]) => setConfig({ ...config, rules });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate({
      task_ranking: config.task_ranking ?? true,
      rules: config.rules.map(cleanRule),
      executors: Object.fromEntries(
        Object.entries(config.executors).map(([id, entry]) => [id, cleanEntry(entry)]),
      ),
    });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <p className="text-sm text-muted">{t('intro')}</p>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={config.task_ranking ?? true}
          onChange={(event) => setConfig({ ...config, task_ranking: event.target.checked })}
        />
        {t('taskRanking')}
      </label>
      <h3 className="text-sm font-semibold">{t('rules.title')}</h3>
      {config.rules.map((rule, index) => (
        <Rule
          key={index}
          rule={rule}
          number={index + 1}
          onChange={(next) => setRules(config.rules.map((r, i) => (i === index ? next : r)))}
          onUp={() => {
            const rules = [...config.rules];
            rules.splice(index - 1, 0, ...rules.splice(index, 1));
            setRules(rules);
          }}
          onRemove={() => setRules(config.rules.filter((_, i) => i !== index))}
        />
      ))}
      <Button variant="secondary" onClick={() => setRules([...config.rules, { tier: 'default' }])}>
        {t('rules.add')}
      </Button>
      <h3 className="text-sm font-semibold">{t('executors.title')}</h3>
      {Object.entries(config.executors).map(([id, entry]) => (
        <Executor
          key={id}
          id={id}
          entry={entry}
          onChange={(next) =>
            setConfig({ ...config, executors: { ...config.executors, [id]: next } })
          }
        />
      ))}
      {save.error && <p role="alert">{errorText(t, save.error)}</p>}
      {save.isSuccess && <p role="status">{t('saved')}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={save.isPending}>
          {t('save')}
        </Button>
        <Button variant="ghost" disabled={save.isPending} onClick={() => save.mutate({})}>
          {t('reset')}
        </Button>
      </div>
    </form>
  );
}

function Models() {
  const { data } = useQuery(modelsQuery);
  return data ? (
    <>
      <Form initial={data} />
      <ModelReport />
    </>
  ) : null;
}

export default defineSection({ titleKey: 'models:title', order: 30, component: Models });
