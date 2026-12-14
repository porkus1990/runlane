/** The import assistant (PLAN 10.1 and 11). */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { defineRoute } from '../app/route.ts';
import { Button } from '../components/Button.tsx';
import { importsQuery, isBusy, useImport } from '../components/import/api.ts';
import { GroupStep } from '../components/import/GroupStep.tsx';
import { PreviewStep, Progress } from '../components/import/PreviewStep.tsx';
import { SourceStep } from '../components/import/SourceStep.tsx';
import { Panel } from '../components/Panel.tsx';
import { api, errorText } from '../lib/api.ts';

function Current({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useTranslation('import');
  const client = useQueryClient();
  const current = useImport(id);
  const [regrouping, setRegrouping] = useState(false);
  const discard = useMutation({
    mutationFn: () => api(`/imports/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      onClose();
      return client.invalidateQueries({ queryKey: ['imports'] });
    },
  });
  if (current.error) return <p role="alert">{errorText(t, current.error)}</p>;
  const data = current.data;
  if (!data) return null;
  const analysed = data.tasks.some((task) => task.kind === 'analysis');
  const busy = isBusy(data);
  // A new analysis leaves the grouping view again.
  const grouping = !analysed || (regrouping && !busy);

  return (
    <div className="flex flex-col gap-4">
      {data.tasks.length > 0 && <Progress current={data} />}
      {grouping ? (
        <GroupStep current={data} />
      ) : (
        !busy && <PreviewStep current={data} onBack={() => setRegrouping(true)} />
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={onClose}>
          {t('later')}
        </Button>
        <Button variant="ghost" onClick={() => discard.mutate()}>
          {t('discard')}
        </Button>
      </div>
    </div>
  );
}

function ImportPage() {
  const { t } = useTranslation('import');
  const [id, setId] = useState<string | null>(null);
  const imports = useQuery(importsQuery);
  const open = imports.data?.filter((i) => !i.done) ?? [];

  return (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      {id ? (
        <Current id={id} onClose={() => setId(null)} />
      ) : (
        <>
          {open.length > 0 && (
            <Panel className="flex flex-col gap-2">
              <h2 className="font-semibold">{t('open')}</h2>
              {open.map((entry) => (
                <Button
                  key={entry.id}
                  variant="secondary"
                  className="self-start"
                  onClick={() => setId(entry.id)}
                >
                  {entry.names.join(', ')}
                </Button>
              ))}
            </Panel>
          )}
          <SourceStep onCreated={setId} />
        </>
      )}
    </div>
  );
}

export default defineRoute({
  path: '/import',
  component: ImportPage,
  nav: { labelKey: 'import:nav', order: 20 },
});
