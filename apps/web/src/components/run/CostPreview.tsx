import { USD_MICROS, type CostPreview } from '@werkbank/shared';
import { useTranslation } from 'react-i18next';
import { formatCost } from '../../runs/format.ts';

export function StartCost({ cost }: { cost: CostPreview | undefined }) {
  const { t } = useTranslation(['costs', 'models']);
  if (!cost) return null;
  const amount = (micros: number | null) =>
    micros === null ? t('unknown') : formatCost(micros / USD_MICROS);
  return (
    <div className="mb-2 text-sm text-muted">
      <dl className="grid gap-x-3 sm:grid-cols-[auto_1fr]">
        {cost.model_selection && (
          <>
            <dt>{t('models:selection.model')}</dt>
            <dd>{cost.model_selection.model ?? t('models:executorDefault')}</dd>
            <dt>{t('models:selection.rule')}</dt>
            <dd>
              {t('models:selection.rules.' + cost.model_selection.rule, {
                number: cost.model_selection.rule_index,
              })}
            </dd>
            {cost.model_selection.alternatives.length > 0 && (
              <>
                <dt>{t('models:selection.alternatives')}</dt>
                <dd>{cost.model_selection.alternatives.join(', ')}</dd>
              </>
            )}
            {cost.price_version_id && (
              <>
                <dt>{t('models:selection.price')}</dt>
                <dd>{cost.price_version_id}</dd>
              </>
            )}
          </>
        )}
        <dt>{t('estimate')}</dt>
        <dd>{amount(cost.estimate_micros)}</dd>
        <dt>{t('ceiling')}</dt>
        <dd>{amount(cost.ceiling_micros)}</dd>
        <dt>{t('reserved')}</dt>
        <dd>{amount(cost.held_micros)}</dd>
        <dt>{t('charged')}</dt>
        <dd>{amount(cost.charged_micros)}</dd>
        {cost.available_micros !== null && (
          <>
            <dt>{t('available')}</dt>
            <dd>{amount(cost.available_micros)}</dd>
          </>
        )}
      </dl>
      {cost.reason && (
        <p className={cost.strict ? 'text-warning' : undefined}>{t('errors.' + cost.reason)}</p>
      )}
      {cost.model_selection?.blocked && (
        <p role="status" className="text-warning">
          {t('models:errors.ineligible')}
        </p>
      )}
      {cost.model_selection?.independent_review && <p>{t('models:selection.independentReview')}</p>}
    </div>
  );
}

export function costBlocksStart(cost: CostPreview | undefined) {
  return (
    !!cost?.model_selection?.blocked ||
    (!!cost?.reason && (cost.strict || ['blocked', 'insufficient'].includes(cost.reason)))
  );
}
