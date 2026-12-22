import { PriceVersions } from '../components/PriceVersions.tsx';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation } from '@tanstack/react-query';
import { USD_MICROS } from '@werkbank/shared';
import { api, errorText } from '../lib/api.ts';
import { projectsQuery } from '../board/api.ts';
import { defineSection } from '../app/section.ts';
import { Field } from '../components/Field.tsx';
import { Select } from '../components/Select.tsx';
import { Button } from '../components/Button.tsx';

type Row = {
  provider: string;
  model: string;
  operation_id: string;
  hold: {
    id: string;
    run_id: string;
    attempt_id: string;
    state: 'held' | 'issued' | 'uncertain' | 'final' | 'void';
    charged_micros: number;
    ceiling_micros: number;
  };
};
type BillingData = {
  holds: Row[];
  held_micros: number;
  charged_micros: number;
  unknown_cost_runs: number;
  next: string | null;
};
const amount = (n: number) => (n / USD_MICROS).toFixed(6) + ' USD';

function Settle({ row, path, reload }: { row: Row; path: string; reload: () => void }) {
  const { t } = useTranslation('costs');
  const correction = row.hold.state === 'final';
  const [sum, setSum] = useState('');
  const [receipt, setReceipt] = useState('');
  const [checked, setChecked] = useState(false);
  const total = Math.round(Number(sum.replace(',', '.')) * USD_MICROS);
  const save = useMutation({
    mutationFn: () =>
      api(path + '/' + row.hold.attempt_id + '/reconcile', {
        method: 'POST',
        body: {
          operation_id: row.operation_id,
          expected_charged_micros: row.hold.charged_micros,
          total_micros: total,
          receipt_ref: receipt,
          correction,
        },
      }),
    onSuccess: reload,
  });
  return (
    <details>
      <summary className="cursor-pointer py-2">{t(correction ? 'adjust' : 'settle')}</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (checked) save.mutate();
        }}
      >
        <fieldset disabled={save.isPending || save.isSuccess} className="grid gap-3">
          <p>{t('help')}</p>
          <Field
            label={t('total')}
            required
            inputMode="decimal"
            pattern="[0-9]+([.,][0-9]{1,6})?"
            value={sum}
            onChange={(e) => {
              setChecked(false);
              setSum(e.target.value);
            }}
          />
          <Field
            label={t('receipt')}
            required
            type="text"
            maxLength={120}
            value={receipt}
            onChange={(e) => {
              setChecked(false);
              setReceipt(e.target.value);
            }}
          />
          {sum && Number.isSafeInteger(total) && total > row.hold.ceiling_micros && (
            <p role="alert">{t('over')}</p>
          )}
          <label>
            <input
              type="checkbox"
              checked={checked}
              onChange={(e) => setChecked(e.target.checked)}
              required
            />{' '}
            {t('checked')}
          </label>
          <Button
            type="submit"
            disabled={
              !checked ||
              !Number.isSafeInteger(total) ||
              total < row.hold.charged_micros + (correction ? 1 : 0) ||
              !receipt.trim()
            }
          >
            {t('book')}
          </Button>
        </fieldset>
        {save.error && <p role="alert">{errorText(t, save.error)}</p>}
        {save.isSuccess && <p role="status">{t('booked')}</p>}
      </form>
    </details>
  );
}
function Billing() {
  const { t } = useTranslation('costs');
  const projects = useQuery(projectsQuery);
  const [project, setProject] = useState('');
  const [pages, setPages] = useState<string[]>([]);
  const after = pages.at(-1);
  const path = '/projects/' + project + '/costs';
  const data = useQuery({
    queryKey: ['billing', project, after],
    enabled: !!project,
    refetchOnWindowFocus: false,
    queryFn: () => api<BillingData>(path + (after ? '?after=' + after : '')),
  });
  const current = data.data;
  return (
    <div className="grid min-w-0 gap-3">
      <PriceVersions />
      <Select
        label={t('project')}
        value={project}
        onChange={(e) => {
          setProject(e.target.value);
          setPages([]);
        }}
      >
        <option value="">{t('choose')}</option>
        {projects.data?.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </Select>
      {(data.error || projects.error) && (
        <p role="alert">{errorText(t, data.error || projects.error)}</p>
      )}
      {current && (
        <>
          <p>
            {t('charged')} · {amount(current.charged_micros)}
            <br />
            {t('reserved')} · {amount(current.held_micros)}
            <br />
            {t('unresolved')} · {current.unknown_cost_runs}
          </p>
          {!current.holds.length && <p>{t('none')}</p>}
          {current.holds.map((row) => (
            <div key={row.operation_id} className="break-words border-t border-border pt-3">
              <strong>
                {row.provider} · {row.model}
              </strong>{' '}
              · {t('state.' + row.hold.state)}
              <p className="text-sm">
                {row.hold.run_id} · {amount(row.hold.charged_micros)} /{' '}
                {amount(row.hold.ceiling_micros)}
              </p>
              {['uncertain', 'final'].includes(row.hold.state) && (
                <Settle row={row} path={path} reload={() => void data.refetch()} />
              )}
            </div>
          ))}
          {!!pages.length && (
            <Button variant="secondary" onClick={() => setPages(pages.slice(0, -1))}>
              {t('previous')}
            </Button>
          )}
          {current.next && (
            <Button variant="secondary" onClick={() => setPages([...pages, current.next!])}>
              {t('next')}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
export default defineSection({
  titleKey: 'costs:title',
  order: 34,
  ownerOnly: true,
  component: Billing,
});
