import { useTranslation } from 'react-i18next';
import type { Preview } from '../../sync/api.ts';

/** Result of a dry run: what a sync would change. Nothing has been written. */
export function PreviewTable({ preview, hints }: { preview: Preview; hints: boolean }) {
  const { t } = useTranslation('sync');
  return (
    <div className="flex flex-col gap-2" role="region" aria-label={t('preview.title')}>
      <p className="text-sm text-muted">{t('preview.noWrite')}</p>
      {preview.changes.length === 0 ? (
        <p role="status">{t('preview.none')}</p>
      ) : (
        <>
          <p role="status" className="text-sm">
            {t('preview.summary', { total: preview.total })}
            {preview.truncated && ` ${t('preview.truncated')}`}
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm" aria-label={t('preview.tableLabel')}>
              <thead>
                <tr>
                  <th scope="col" className="p-2">
                    {t('preview.kind')}
                  </th>
                  <th scope="col" className="p-2">
                    {t('preview.itemTitle')}
                  </th>
                  <th scope="col" className="p-2">
                    {t('preview.fields')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {preview.changes.map((change, index) => (
                  <tr key={`${change.external_id}-${index}`} className="border-t border-border">
                    <td className="p-2">
                      {t(
                        hints && change.kind === 'conflict'
                          ? 'preview.kinds.hint'
                          : `preview.kinds.${change.kind}`,
                      )}
                    </td>
                    <td className="min-w-0 break-words p-2">
                      {change.title || t('preview.noTitle')}
                    </td>
                    <td className="break-words p-2">{change.fields.join(', ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
