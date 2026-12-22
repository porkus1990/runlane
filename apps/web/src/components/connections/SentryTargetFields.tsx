import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { projectsQuery } from '../../board/api.ts';
import { errorText } from '../../lib/api.ts';
import { Field } from '../Field.tsx';
import { Select } from '../Select.tsx';

export type SentryTarget = { organization: string; sentryProject: string; project: string };
export const emptySentryTarget: SentryTarget = { organization: '', sentryProject: '', project: '' };

export function SentryTargetFields({
  target,
  change,
}: {
  target: SentryTarget;
  change: (field: keyof SentryTarget, value: string) => void;
}) {
  const { t } = useTranslation('flows');
  const projects = useQuery(projectsQuery);
  return (
    <>
      {(['organization', 'sentryProject'] as const).map((field) => (
        <Field
          key={field}
          label={t('sentry.' + field)}
          required
          autoComplete="off"
          spellCheck={false}
          maxLength={63}
          pattern={field === 'organization' ? '[a-z0-9\\-]+' : '[a-z0-9_\\-]+'}
          value={target[field]}
          onChange={(event) => change(field, event.target.value)}
        />
      ))}
      <Select
        required
        label={t('project')}
        value={target.project}
        onChange={(event) => change('project', event.target.value)}
      >
        <option value="">{t('choose')}</option>
        {projects.data
          ?.filter((p) => !p.archived)
          .map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
      </Select>
      {projects.isLoading && <p role="status">{t('common:loading')}</p>}
      {projects.error && <p role="alert">{errorText(t, projects.error)}</p>}
    </>
  );
}
