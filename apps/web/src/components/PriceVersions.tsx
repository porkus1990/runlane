import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { priceVersionInputSchema, USD_MICROS, type PriceVersionInput } from '@werkbank/shared';
import { api, errorText } from '../lib/api.ts';
import { formatDateTime } from '../i18n/format.ts';
import { Field } from './Field.tsx';
import { Select } from './Select.tsx';
import { Button } from './Button.tsx';

const rateFields = [
  'input_rate_micros',
  'output_rate_micros',
  'tool_rate_micros',
  'minimum_micros',
] as const;
type PriceList = {
  operation_id: string;
  prices: { id: string; source_price: PriceVersionInput }[];
};
export function PriceVersions() {
  const { t } = useTranslation('costs');
  const [open, setOpen] = useState(false);
  const [eur, setEur] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const prices = useQuery({
    queryKey: ['price-versions'],
    queryFn: () => api<PriceList>('/automation/prices'),
    enabled: open,
    refetchOnWindowFocus: false,
  });
  const add = useMutation({
    mutationFn: (body: PriceVersionInput) => api('/automation/prices', { method: 'POST', body }),
    onSuccess: async () => {
      await prices.refetch();
    },
  });
  function submit(data: FormData) {
    const value = (key: string) => String(data.get(key) ?? '').trim();
    const amount = (key: string) => Math.round(Number(value(key).replace(',', '.')) * USD_MICROS);
    const date = (key: string) => {
      const local = new Date(value(key));
      return Number.isNaN(local.getTime()) ? null : local.toISOString();
    };
    const parsed = priceVersionInputSchema.safeParse({
      operation_id: prices.data?.operation_id,
      provider: value('provider'),
      model: value('model'),
      units_per_rate: Number(value('units')),
      currency: eur ? 'EUR' : 'USD',
      valid_from: date('from'),
      valid_until: date('until'),
      ...Object.fromEntries(rateFields.map((key) => [key, amount(key)])),
      fx: eur
        ? {
            usd_micros_per_eur: amount('exchange'),
            quoted_at: date('when'),
            source: value('source'),
          }
        : null,
    });
    setInvalid(!parsed.success);
    if (parsed.success) add.mutate(parsed.data);
  }
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer py-2">{t('prices.title')}</summary>
      {open && (
        <>
          <p className="text-sm">{t('prices.note')}</p>
          {prices.data?.prices.map(({ id, source_price: p }) => (
            <details key={id} className="my-2 wrap-anywhere">
              <summary className="cursor-pointer">
                {p.provider} · {p.model} · {formatDateTime(p.valid_from)}
              </summary>
              <p>
                {id} · {p.currency} · {p.units_per_rate}
              </p>
              {p.valid_until && (
                <p>
                  {t('prices.until')} · {formatDateTime(p.valid_until)}
                </p>
              )}
              {rateFields.map((key) => (
                <p key={key}>
                  {t('prices.' + key)} · {p[key] / USD_MICROS}
                </p>
              ))}
              {p.fx && (
                <p>
                  {p.fx.usd_micros_per_eur / USD_MICROS} USD/EUR · {formatDateTime(p.fx.quoted_at)}{' '}
                  · {p.fx.source}
                </p>
              )}
            </details>
          ))}
          <form
            className="mt-4"
            onSubmit={(e) => {
              e.preventDefault();
              submit(new FormData(e.currentTarget));
            }}
          >
            <fieldset
              className="grid gap-3 sm:grid-cols-2"
              disabled={!prices.data || add.isPending}
              onChange={() => {
                add.reset();
                setInvalid(false);
              }}
            >
              <Field
                name="provider"
                required
                maxLength={64}
                label={t('prices.provider')}
                placeholder="openai"
              />
              <Field name="model" required maxLength={128} label={t('prices.model')} />
              <Select
                name="currency"
                label={t('prices.currency')}
                value={eur ? 'EUR' : 'USD'}
                onChange={(e) => setEur(e.target.value === 'EUR')}
              >
                <option>USD</option>
                <option>EUR</option>
              </Select>
              <Field
                name="units"
                required
                type="number"
                step={1}
                min={1}
                defaultValue={1000000}
                label={t('prices.units')}
              />
              {rateFields.map((key) => (
                <Field
                  key={key}
                  name={key}
                  required
                  inputMode="decimal"
                  pattern="[0-9]+([.,][0-9]{1,6})?"
                  label={t('prices.' + key)}
                />
              ))}
              <Field name="from" type="datetime-local" required label={t('prices.from')} />
              <Field name="until" type="datetime-local" label={t('prices.until')} />
              {eur && (
                <>
                  <Field
                    name="exchange"
                    required
                    inputMode="decimal"
                    pattern="[0-9]+([.,][0-9]{1,6})?"
                    label={t('prices.exchange')}
                  />
                  <Field name="when" required type="datetime-local" label={t('prices.when')} />
                  <Field name="source" required maxLength={400} label={t('prices.source')} />
                </>
              )}
              <Button type="submit" disabled={add.isSuccess}>
                {t('prices.save')}
              </Button>
            </fieldset>
            {invalid && <p role="alert">{t('prices.invalid')}</p>}
            {(add.error || prices.error) && (
              <p role="alert">{errorText(t, add.error ?? prices.error)}</p>
            )}
            {add.isSuccess && <p role="status">{t('prices.saved')}</p>}
          </form>
        </>
      )}
    </details>
  );
}
