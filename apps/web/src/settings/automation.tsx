/** Emergency stop and limits (PLAN 6.9). */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { meQuery } from '../lib/auth.ts';
import { api, errorText } from '../lib/api.ts';
import { automationQuery, useAutomation, type Automation } from '../runs/api.ts';
import { formatCost } from '../runs/format.ts';

export function useSave() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<Automation>) =>
      api<Automation>('/automation', { method: 'PATCH', body: patch }),
    onSuccess: (state) => {
      client.setQueryData(automationQuery.queryKey, state);
      void client.invalidateQueries({ queryKey: ['projects', 'workspace'] });
      void client.invalidateQueries({ queryKey: ['projects', 'counts'] });
    },
  });
}

function Limits({ state }: { state: Automation }) {
  const { t } = useTranslation('automation');
  const save = useSave();
  const [budget, setBudget] = useState(state.daily_budget_usd?.toString() ?? '');
  const [parallel, setParallel] = useState(state.max_parallel.toString());
  const [perCard, setPerCard] = useState(state.max_runs_per_card_per_day.toString());
  const [turns, setTurns] = useState(state.max_turns_per_run?.toString() ?? '');
  const [tokens, setTokens] = useState(state.max_tokens_per_run?.toString() ?? '');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate({
      daily_budget_usd: budget === '' ? null : Number(budget),
      max_parallel: Number(parallel),
      max_runs_per_card_per_day: Number(perCard),
      max_turns_per_run: turns === '' ? null : Number(turns),
      max_tokens_per_run: tokens === '' ? null : Number(tokens),
    });
  };
  return (
    <form onSubmit={submit} className="settings-limits">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field
          label={t('budget')}
          type="number"
          min={0}
          step="0.01"
          hint={t('budgetHint')}
          value={budget}
          onChange={(e) => setBudget(e.target.value)}
        />
        <Field
          label={t('parallel')}
          type="number"
          min={1}
          step={1}
          required
          value={parallel}
          onChange={(e) => setParallel(e.target.value)}
        />
        <Field
          label={t('perCard')}
          type="number"
          min={1}
          step={1}
          required
          value={perCard}
          onChange={(e) => setPerCard(e.target.value)}
        />
        <Field
          label={t('maxTurns')}
          type="number"
          min={1}
          step={1}
          hint={t('capHint')}
          value={turns}
          onChange={(e) => setTurns(e.target.value)}
        />
        <Field
          label={t('maxTokens')}
          type="number"
          min={1}
          step={1}
          hint={t('capHint')}
          value={tokens}
          onChange={(e) => setTokens(e.target.value)}
        />
      </div>
      <p className="text-sm text-muted">{t('projectLimitHint')}</p>
      {save.error && <p role="alert">{errorText(t, save.error)}</p>}
      <div className="flex flex-wrap items-center justify-end gap-3">
        <Button type="submit" disabled={save.isPending}>
          {t('save')}
        </Button>
        {save.isSuccess && <span role="status">{t('saved')}</span>}
      </div>
    </form>
  );
}

function AutomationSettings() {
  const { t } = useTranslation('automation');
  const state = useAutomation();
  const owner = useQuery(meQuery).data?.role === 'owner';
  const pause = useSave();
  if (state.error) return <p role="alert">{errorText(t, state.error)}</p>;
  if (!state.data) return <p className="text-muted">{t('common:loading')}</p>;
  const { paused, spent_today_usd, budget_warning, budget_exhausted } = state.data;
  return (
    <>
      <label className="settings-pause">
        <span>
          <strong>{t('pause')}</strong>
          <span id="settings-pause-help" className={paused ? 'text-warning' : 'text-muted'}>
            {t(paused ? 'pausedNow' : 'pauseHint')}
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-label={t('pause')}
          aria-describedby="settings-pause-help"
          checked={paused}
          disabled={!owner || pause.isPending}
          onChange={(e) => pause.mutate({ paused: e.target.checked })}
        />
      </label>
      {pause.error && <p role="alert">{errorText(t, pause.error)}</p>}
      <p className="settings-spend">
        {t('spent', { amount: formatCost(spent_today_usd) })}
        {typeof state.data.reserved_today_usd === 'number' && state.data.reserved_today_usd > 0 && (
          <span className="block">
            {t('reserved', { amount: formatCost(state.data.reserved_today_usd) })}
          </span>
        )}
        {typeof state.data.available_today_usd === 'number' && (
          <span className="block">
            {t('available', { amount: formatCost(state.data.available_today_usd) })}
          </span>
        )}
        {!!state.data.unknown_cost_runs && (
          <span className="block text-warning">
            {t('unknownCost', { amount: state.data.unknown_cost_runs })}
          </span>
        )}
        {budget_exhausted ? (
          <span className="block text-danger">{t('exhausted')}</span>
        ) : (
          budget_warning && <span className="block text-warning">{t('warning')}</span>
        )}
      </p>
      {owner && <Limits state={state.data} />}
    </>
  );
}

export default defineSection({
  titleKey: 'automation:title',
  order: 15,
  component: AutomationSettings,
});
