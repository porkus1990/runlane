/** The import assistant (PLAN 10.1 and 11). */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/Button.tsx';
import { Glyph } from '../components/Glyph.tsx';
import { importsQuery, isBusy, useImport } from '../components/import/api.ts';
import { GroupStep } from '../components/import/GroupStep.tsx';
import { PreviewStep, Progress } from '../components/import/PreviewStep.tsx';
import { SourceStep } from '../components/import/SourceStep.tsx';
import { Panel } from '../components/Panel.tsx';
import { api, errorText } from '../lib/api.ts';
import '../styles/project-tools.css';

const stages = ['source.title', 'groups.title', 'progress.title', 'preview.title'] as const;

function ImportStages({ step }: { step: number }) {
  const { t } = useTranslation('import');
  return (
    <ol className="import-stages" aria-label={t('title')}>
      {stages.map((label, index) => (
        <li
          key={label}
          aria-current={index === step ? 'step' : undefined}
          data-complete={index < step}
        >
          <span aria-hidden="true">
            {index < step ? <Glyph name="Check" size={14} /> : index + 1}
          </span>
          {t(label)}
        </li>
      ))}
    </ol>
  );
}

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
  if (current.error)
    return (
      <p role="alert">
        {errorText(t, current.error)}{' '}
        <Button variant="secondary" onClick={onClose}>
          {t('later')}
        </Button>
      </p>
    );
  const data = current.data;
  if (!data) return <p role="status">{t('common:loading')}</p>;
  const analysed = data.tasks.some((task) => task.kind === 'analysis');
  const busy = isBusy(data);
  // A new analysis leaves the grouping view again.
  const grouping = !analysed || (regrouping && !busy);

  return (
    <div className="flex flex-col gap-4">
      <ImportStages step={grouping ? 1 : busy ? 2 : 3} />
      {data.tasks.length > 0 && <Progress current={data} />}
      {grouping ? (
        <GroupStep current={data} onAnalyze={() => setRegrouping(false)} />
      ) : (
        !busy && <PreviewStep current={data} onBack={() => setRegrouping(true)} />
      )}
      {discard.error && <p role="alert">{errorText(t, discard.error)}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={onClose}>
          <Glyph name="Clock3" size={16} />
          {t('later')}
        </Button>
        <Button variant="ghost" disabled={discard.isPending} onClick={() => discard.mutate()}>
          {t('discard')}
        </Button>
      </div>
    </div>
  );
}

export default function ImportPage() {
  const { t } = useTranslation('import');
  const [id, setId] = useState<string | null>(null);
  const imports = useQuery(importsQuery);
  const open = imports.data?.filter((i) => !i.done) ?? [];

  return (
    <div className="project-tool project-import">
      <h1>{t('title')}</h1>
      {id ? (
        <Current id={id} onClose={() => setId(null)} />
      ) : (
        <>
          <ImportStages step={0} />
          {imports.error && <p role="alert">{errorText(t, imports.error)}</p>}
          {open.length > 0 && (
            <Panel className="flex flex-col gap-2">
              <h2 className="project-tool-title">
                <Glyph name="History" size={20} />
                {t('open')}
              </h2>
              {open.map((entry) => (
                <Button
                  key={entry.id}
                  variant="secondary"
                  className="self-start"
                  onClick={() => setId(entry.id)}
                >
                  {entry.names.join(', ')} <Glyph name="ArrowRight" size={16} />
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
