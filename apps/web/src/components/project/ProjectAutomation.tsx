import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { Project, ProjectRepo } from '@runlane/shared';
import type { AutomationPolicy } from '@runlane/shared/automation';
import {
  activeOrder,
  policyExpired,
  policyPath,
  policyQuery,
  refreshOrders,
  type ProjectAutomation as Response,
} from '../../automation/api.ts';
import { intentLabel } from '../../automation/reasons.ts';
import { boardQuery } from '../../board/api.ts';
import { api, errorText } from '../../lib/api.ts';
import { isPractice } from '../../lib/practice.ts';
import { Button } from '../Button.tsx';
import { Check } from '../Check.tsx';
import { Field } from '../Field.tsx';
import { Select } from '../Select.tsx';
import { ExecutorSelect } from '../models/ExecutorSelect.tsx';
import { AutomationSentry } from './AutomationSentry.tsx';

type Props = { project: Project; repos: ProjectRepo[]; initiallyOpen?: boolean };
const issuing = (p: AutomationPolicy) => p.mode === 'pr' || p.mode === 'auto';

function localTime(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function PolicyEditor({ project, repos, data }: { data: Response } & Props) {
  const { t } = useTranslation('orders');
  const client = useQueryClient();
  const [draft, setDraft] = useState(data.policy);
  const [paths, setPaths] = useState(draft.paths.join('\n'));
  const [saved, setSaved] = useState(false);
  const cards = useQuery(boardQuery(project.slug)).data?.cards;
  const path = policyPath(project.id);
  const preview = useMutation({
    mutationFn: (candidate: AutomationPolicy) =>
      api<Response>(path + '/preview', { method: 'POST', body: candidate }),
    onError: () => client.invalidateQueries({ queryKey: policyQuery(project.id).queryKey }),
  });
  const put = useMutation({
    mutationFn: (candidate: AutomationPolicy) =>
      api<Response>(path, { method: 'PUT', body: candidate }),
    onSuccess: (result) => {
      client.setQueryData(policyQuery(project.id).queryKey, result);
      setDraft(result.policy);
      setPaths(result.policy.paths.join('\n'));
      preview.reset();
      setSaved(true);
    },
    onSettled: () => refreshOrders(client),
  });
  const busy = put.isPending || preview.isPending;
  const stale = draft.version !== data.policy.version;
  const change = (patch: Partial<AutomationPolicy>) => {
    preview.reset();
    put.reset();
    setSaved(false);
    setDraft({ ...draft, ...patch });
  };
  const error = preview.error ?? put.error;
  const result = preview.data;
  const active = result?.intents.filter(activeOrder) ?? [];
  const replacement =
    !!result &&
    (Object.keys(result.policy) as Array<keyof AutomationPolicy>).some(
      (k) =>
        k !== 'version' &&
        k !== 'paused' &&
        JSON.stringify(result.policy[k]) !== JSON.stringify(data.policy[k]),
    );
  const cardsById = new Map(cards?.map((c) => [c.id, c.ref + ' · ' + c.title]));
  const sourceEnabled =
    issuing(data.policy) &&
    !data.policy.paused &&
    !policyExpired(data.policy) &&
    data.policy.allow_sources &&
    !!data.policy.repo_id &&
    data.policy.budget_usd !== 0;
  return (
    <>
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && !stale) preview.mutate(draft);
        }}
      >
        <fieldset disabled={busy || stale} className="flex min-w-0 flex-col gap-3">
          <Select
            label={t('modeLabel')}
            value={draft.mode}
            onChange={(e) => {
              const mode = e.target.value as AutomationPolicy['mode'];
              change({
                mode,
                goal: mode === 'auto' ? draft.goal : 'pr',
                // Choosing "automatic" means all of it; stopping at the pull request stays a choice.
                ...(mode === 'auto' && draft.mode !== 'auto'
                  ? { goal: 'merge' as const, trust_tests: true }
                  : {}),
                ...(mode === 'off' ? { paused: false, allow_sources: false } : {}),
              });
            }}
          >
            {(['off', 'observe', 'pr', 'auto'] as const).map((m) => (
              <option key={m} value={m}>
                {t('mode.' + m)}
              </option>
            ))}
          </Select>
          <p className="text-sm text-muted">{t('description.' + draft.mode)}</p>
          {draft.mode !== 'off' && (
            <>
              <Check
                checked={draft.paused}
                label={t('pauseProject')}
                onChange={(paused) => change({ paused })}
              />
              <p className="text-sm text-muted">{t('pauseHint')}</p>
              {draft.mode !== 'observe' && (
                <>
                  <Check
                    checked={draft.pickup !== false}
                    label={t('pickup')}
                    onChange={(pickup) => change({ pickup })}
                  />
                  <p className="text-sm text-muted">{t('pickupHint')}</p>
                </>
              )}
              {draft.mode === 'auto' && (
                <Select
                  label={t('goalLabel')}
                  value={draft.goal}
                  onChange={(e) => change({ goal: e.target.value as AutomationPolicy['goal'] })}
                >
                  {(['pr', 'merge', 'release'] as const).map((goal) => (
                    <option key={goal} value={goal}>
                      {t('goal.' + goal)}
                    </option>
                  ))}
                </Select>
              )}
              {draft.mode === 'auto' && draft.goal !== 'pr' && !draft.trust_tests && (
                <p className="text-sm text-warning">{t('goalWarning')}</p>
              )}
              {draft.mode === 'auto' && draft.goal === 'merge' && (
                <>
                  <Check
                    checked={draft.trust_tests ?? false}
                    label={t('trustTests')}
                    onChange={(trust_tests) => change({ trust_tests })}
                  />
                  <p className="text-sm text-muted">{t('trustTestsHint')}</p>
                </>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <Select
                  label={t('repo')}
                  value={draft.repo_id ?? ''}
                  onChange={(e) => {
                    const repo = repos.find((r) => r.id === e.target.value);
                    change({
                      repo_id: repo?.id ?? null,
                      branch: repo?.default_branch || draft.branch,
                    });
                  }}
                >
                  <option value="">{t('repoDefault')}</option>
                  {draft.repo_id && !repos.some((r) => r.id === draft.repo_id) && (
                    <option disabled value={draft.repo_id}>
                      {t('workspace:repoMissing')}
                    </option>
                  )}
                  {repos.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.owner ? r.owner + '/' : ''}
                      {r.name}
                    </option>
                  ))}
                </Select>
                <Field
                  label={t('branch')}
                  value={draft.branch}
                  maxLength={200}
                  required
                  onChange={(e) => change({ branch: e.target.value })}
                />
                <ExecutorSelect
                  label={t('executor')}
                  value={draft.executor ?? ''}
                  model={undefined}
                  inherited={project.defaults.executor}
                  onChange={(id) => change({ executor: id || null, dual_cli: false })}
                />
                {['claude-code', 'codex-cli'].includes(
                  draft.executor ?? project.defaults.executor ?? '',
                ) && (
                  <Check
                    checked={draft.dual_cli ?? false}
                    label={t('dualCLI')}
                    onChange={(dual_cli) => change({ dual_cli })}
                  />
                )}

                <Field
                  label={t('valid')}
                  type="datetime-local"
                  value={localTime(draft.valid_until)}
                  onChange={(e) =>
                    change({
                      valid_until: e.target.value ? new Date(e.target.value).toISOString() : null,
                    })
                  }
                />
                <Field
                  label={t('budget')}
                  type="number"
                  min="0"
                  max="100000"
                  step="any"
                  value={draft.budget_usd ?? ''}
                  onChange={(e) =>
                    change({ budget_usd: e.target.value === '' ? null : e.target.valueAsNumber })
                  }
                />
                <Field
                  label={t('parts')}
                  type="number"
                  min="0"
                  max="10"
                  required
                  value={Number.isFinite(draft.max_children) ? draft.max_children : ''}
                  onChange={(e) => change({ max_children: e.target.valueAsNumber })}
                />
              </div>
              <p className="text-sm text-muted">{t('budgetHint')}</p>
              <label className="flex flex-col gap-1 text-sm font-medium">
                {t('paths')}
                <textarea
                  rows={2}
                  className="min-w-0 rounded-control border border-border bg-bg p-2"
                  value={paths}
                  onChange={(e) => {
                    setPaths(e.target.value);
                    change({
                      paths: e.target.value
                        .split('\n')
                        .map((s) => s.trim())
                        .filter(Boolean),
                    });
                  }}
                />
              </label>
              <Check
                checked={draft.review}
                label={t('review')}
                onChange={(review) => change({ review })}
              />
              {draft.mode === 'auto' && (
                <Check
                  checked={draft.handoff_ci ?? false}
                  label={t('handoffCI')}
                  onChange={(handoff_ci) => change({ handoff_ci })}
                />
              )}
              {draft.mode === 'auto' && (
                <Check
                  checked={draft.handoff_digest ?? false}
                  label={t('handoffDigest')}
                  onChange={(handoff_digest) => change({ handoff_digest })}
                />
              )}
              <Check
                checked={draft.suggest_missing ?? false}
                label={t('suggestMissing')}
                onChange={(suggest_missing) => change({ suggest_missing })}
              />
              <p className="text-sm text-muted">{t('suggestHint')}</p>
              <Check
                checked={draft.source_feedback ?? false}
                label={t('sourceFeedback')}
                onChange={(source_feedback) => change({ source_feedback })}
              />
              <p className="text-sm text-muted">{t('feedbackHint')}</p>
              <Check
                checked={draft.allow_sources}
                label={t('sources')}
                onChange={(allow_sources) => change({ allow_sources })}
              />
              {draft.allow_sources && <p className="text-sm text-muted">{t('sourcesHint')}</p>}
            </>
          )}
          {!result && (
            <Button type="submit" className="self-start" variant="secondary">
              {t('preview')}
            </Button>
          )}
        </fieldset>
        {stale ? (
          <div role="alert">
            <p className="text-sm text-danger">{t('automation:errors.stale')}</p>
            <Button
              variant="secondary"
              onClick={() => {
                change(data.policy);
                setPaths(data.policy.paths.join('\n'));
              }}
            >
              {t('reload')}
            </Button>
          </div>
        ) : (
          result && (
            <div className="flex flex-col gap-3 rounded-panel border border-border bg-surface-2 p-3">
              <h4 className="font-semibold">{t('preview')}</h4>
              <p>{t('previewCounts', result.preview)}</p>
              <p className="text-sm text-muted">
                {t(
                  issuing(result.policy) && result.policy.pickup !== false
                    ? 'existingPickup'
                    : 'existing',
                )}
              </p>
              {!!active.length && (
                <>
                  <p className="text-sm text-warning">
                    {t(
                      result.policy.pickup !== false && ['pr', 'auto'].includes(result.policy.mode)
                        ? 'changedPolicyAuto'
                        : 'changedPolicy',
                    )}
                  </p>
                  <ul className="max-h-44 overflow-y-auto text-sm">
                    {active.map((i) => (
                      <li key={i.card_id} className="break-words">
                        {cardsById.get(i.card_id) ?? t('unknownCard')} ·{' '}
                        {replacement
                          ? t('reauthorize')
                          : result.policy.paused || i.state === 'paused'
                            ? t('reason.paused')
                            : intentLabel(t, i.reason)}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <Button disabled={busy} onClick={() => put.mutate(preview.variables!)}>
                {t('save')}
              </Button>
            </div>
          )
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {errorText(t, error)}
          </p>
        )}
        {saved && <p role="status">{t('saved')}</p>}
      </form>
      <AutomationSentry
        projectId={project.id}
        policyVersion={data.policy.version}
        enabled={sourceEnabled}
      />
    </>
  );
}

export function ProjectAutomation(props: Props) {
  const { t } = useTranslation('orders');
  const [open, setOpen] = useState(props.initiallyOpen ?? false);
  const data = useQuery(policyQuery(props.project.id, open));
  if (isPractice) return null;
  const editor = open && (
    <div className="flex flex-col gap-4">
      {data.error && <p role="alert">{errorText(t, data.error)}</p>}
      {data.isPending && <p>{t('common:loading')}</p>}
      {data.data?.can_manage && <PolicyEditor {...props} data={data.data} />}
    </div>
  );
  if (props.initiallyOpen) return editor;
  return (
    <details
      open={open}
      className="rounded-panel border border-border p-3"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer font-semibold">{t('title')}</summary>
      {open && <div className="mt-3">{editor}</div>}
    </details>
  );
}
