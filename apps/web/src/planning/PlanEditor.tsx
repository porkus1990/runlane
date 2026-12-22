import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  planDraftSchema,
  type KnowledgeVersion,
  type PlanDraft,
  type PlanStep,
} from '@werkbank/shared';
import { Button } from '../components/Button.tsx';
import { Glyph } from '../components/Glyph.tsx';
import { Panel } from '../components/Panel.tsx';

const step = (key: string): PlanStep => ({
  key,
  title: '',
  description: '',
  role: 'developer',
  executor: '',
  model: '',
  phase: 'implementation',
  estimate: { minutes: 15, attempts: 1, input_units: null, output_units: null, tool_units: null },
  criteria: [],
  check_command: '',
  paths: [],
});
const rows = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

export function PlanEditor({
  title,
  initial,
  request,
  options,
  saving,
  submit,
  close,
}: {
  title: string;
  initial: PlanDraft | undefined;
  request: string | undefined;
  options: KnowledgeVersion[];
  saving: boolean;
  submit: (draft: PlanDraft) => void;
  close: () => void;
}) {
  const { t } = useTranslation('planning');
  const [draft, setDraft] = useState<PlanDraft>(
    () =>
      initial ?? {
        request: request ?? '',
        steps: [step('A')],
        edges: [],
        context_refs: [],
        risks: [],
        questions: [],
        parallelism: null,
        requirements: [],
      },
  );
  const [edges, setEdges] = useState(
    draft.edges.map((edge) => edge.predecessor + ' > ' + edge.successor).join('\n'),
  );
  const [validation, invalid] = useState(false);
  const patch = <K extends keyof PlanDraft>(key: K, value: PlanDraft[K]) =>
    setDraft((old) => ({ ...old, [key]: value }));

  return (
    <Panel>
      <h2 className="project-tool-title">
        <Glyph name="ListChecks" size={20} />
        {title}
      </h2>
      <form
        className="project-tool-form"
        onSubmit={(event) => {
          event.preventDefault();
          const links = rows(edges).map((line) => line.split('>').map((item) => item.trim()));
          const cleaned = planDraftSchema.safeParse({
            ...draft,
            edges: links.map(([predecessor, successor]) => ({ predecessor, successor })),
            steps: draft.steps.map((item) => ({
              ...item,
              criteria: item.criteria.filter(Boolean),
              paths: item.paths.filter(Boolean),
              ...(item.required_artifacts && {
                required_artifacts: item.required_artifacts.filter(Boolean),
              }),
            })),
            risks: draft.risks.filter(Boolean),
            questions: draft.questions.filter(Boolean),
            requirements: draft.requirements.map((entry) => ({
              ...entry,
              steps: entry.steps.filter(Boolean),
            })),
          });
          if (links.some((link) => link.length !== 2) || !cleaned.success) {
            invalid(true);
            return;
          }
          invalid(false);
          submit(cleaned.data);
        }}
      >
        <label className="grid gap-1">
          {t('field.request')}
          <textarea
            required
            autoFocus
            value={draft.request}
            onChange={(event) => patch('request', event.target.value)}
          />
        </label>
        <label className="grid gap-1">
          {t('field.parallelism')}
          <input
            type="number"
            min={1}
            max={100}
            value={draft.parallelism ?? ''}
            onChange={(event) =>
              patch('parallelism', event.target.value ? event.target.valueAsNumber : null)
            }
          />
        </label>
        {draft.steps.map((item, index) => (
          <StepEditor
            key={index}
            value={item}
            update={(values) =>
              patch(
                'steps',
                draft.steps.map((old, i) => (i === index ? values : old)),
              )
            }
            remove={
              draft.steps.length > 1
                ? () =>
                    patch(
                      'steps',
                      draft.steps.filter((_, i) => i !== index),
                    )
                : null
            }
          />
        ))}
        <Button
          type="button"
          variant="secondary"
          className="justify-self-start"
          disabled={draft.steps.length >= 100}
          onClick={() => {
            let n = draft.steps.length + 1;
            while (draft.steps.some((item) => item.key === 'S' + n)) n++;
            patch('steps', [...draft.steps, step('S' + n)]);
          }}
        >
          <Glyph name="Plus" size={16} /> {t('addStep')}
        </Button>
        <label className="grid gap-1">
          {t('field.edges')}
          <textarea
            aria-describedby="plan-edge-hint"
            value={edges}
            onChange={(event) => setEdges(event.target.value)}
          />
        </label>
        <p id="plan-edge-hint" className="text-sm text-muted">
          {t('edgesHint')}
        </p>
        <label className="grid gap-1">
          {t('risks')}
          <textarea
            value={draft.risks.join('\n')}
            onChange={(event) => patch('risks', event.target.value.split('\n'))}
          />
        </label>
        <label className="grid gap-1">
          {t('questions')}
          <textarea
            value={draft.questions.join('\n')}
            onChange={(event) => patch('questions', event.target.value.split('\n'))}
          />
        </label>
        {draft.requirements.map((item, index) => (
          <fieldset className="grid gap-2" key={index}>
            <legend>{item.requirement}</legend>
            <label className="grid gap-1">
              {t('requirementSteps')}
              <input
                value={item.steps.join(',')}
                onChange={(event) =>
                  patch(
                    'requirements',
                    draft.requirements.map((entry, pos) =>
                      pos === index
                        ? {
                            ...entry,
                            steps: event.target.value.split(',').map((key) => key.trim()),
                          }
                        : entry,
                    ),
                  )
                }
              />
            </label>
            <label className="grid gap-1">
              {t('field.questions')}
              <input
                value={item.question ?? ''}
                onChange={(event) =>
                  patch(
                    'requirements',
                    draft.requirements.map((entry, pos) =>
                      pos === index ? { ...entry, question: event.target.value || null } : entry,
                    ),
                  )
                }
              />
            </label>
          </fieldset>
        ))}
        {(options.length > 0 || draft.context_refs.length > 0) && (
          <fieldset className="grid gap-2">
            <legend>{t('sources')}</legend>
            {draft.context_refs
              .filter(
                (ref) =>
                  !options.some(
                    (entry) => entry.entry_id === ref.entry_id && entry.version === ref.version,
                  ),
              )
              .map((ref) => (
                <Button
                  type="button"
                  key={ref.entry_id}
                  variant="secondary"
                  className="justify-self-start"
                  onClick={() =>
                    patch(
                      'context_refs',
                      draft.context_refs.filter((entry) => entry.entry_id !== ref.entry_id),
                    )
                  }
                >
                  {t('dropSource', { id: ref.entry_id, version: ref.version })}
                </Button>
              ))}
            {options.map((entry) => (
              <label key={entry.entry_id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.context_refs.some(
                    (ref) => ref.entry_id === entry.entry_id && ref.version === entry.version,
                  )}
                  onChange={(event) => {
                    const remaining = draft.context_refs.filter(
                      (ref) => ref.entry_id !== entry.entry_id,
                    );
                    patch(
                      'context_refs',
                      event.target.checked
                        ? [...remaining, { entry_id: entry.entry_id, version: entry.version }]
                        : remaining,
                    );
                  }}
                />
                {entry.content.title} · v{entry.version}
              </label>
            ))}
          </fieldset>
        )}
        {validation && <p role="alert">{t('formInvalid')}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={saving}>
            {t('save')}
          </Button>
          <Button type="button" variant="secondary" onClick={close}>
            {t('cancel')}
          </Button>
        </div>
      </form>
    </Panel>
  );
}

function StepEditor({
  value,
  update,
  remove,
}: {
  value: PlanStep;
  update: (value: PlanStep) => void;
  remove: (() => void) | null;
}) {
  const { t } = useTranslation('planning');
  const patch = <K extends keyof PlanStep>(key: K, next: PlanStep[K]) =>
    update({ ...value, [key]: next });
  return (
    <fieldset className="plan-step-form">
      <legend>
        {t('step')} {value.key}
      </legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {(['key', 'title', 'executor', 'model', 'check_command'] as const).map((key) => (
          <label key={key} className="grid gap-1">
            {t('field.' + key)}
            <input
              required
              value={value[key]}
              onChange={(event) => patch(key, event.target.value)}
            />
          </label>
        ))}
        <label className="grid gap-1">
          {t('field.role')}
          <select
            value={value.role}
            onChange={(event) => patch('role', event.target.value as PlanStep['role'])}
          >
            {(['developer', 'reviewer', 'tester', 'designer', 'planner'] as const).map((role) => (
              <option key={role} value={role}>
                {t('role.' + role)}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1">
          {t('field.work_area')}
          <select
            value={value.work_area ?? ''}
            onChange={(event) =>
              patch('work_area', (event.target.value || undefined) as PlanStep['work_area'])
            }
          >
            <option value="">{t('noWorkArea')}</option>
            <option value="frontend">Frontend</option>
            <option value="backend">Backend</option>
          </select>
        </label>
        <label className="grid gap-1">
          {t('field.phase')}
          <select
            value={value.phase}
            onChange={(event) => patch('phase', event.target.value as PlanStep['phase'])}
          >
            {(['planning', 'implementation', 'testing', 'review'] as const).map((phase) => (
              <option key={phase} value={phase}>
                {t('phase.' + phase)}
              </option>
            ))}
          </select>
        </label>
        {(['minutes', 'attempts'] as const).map((key) => (
          <label key={key} className="grid gap-1">
            {t('field.' + key)}
            <input
              required
              type="number"
              min={1}
              max={key === 'attempts' ? 20 : 100000}
              value={value.estimate[key] || ''}
              onChange={(event) =>
                patch('estimate', { ...value.estimate, [key]: event.target.valueAsNumber || 0 })
              }
            />
          </label>
        ))}
      </div>
      <div className="grid gap-3 lg:grid-cols-3">
        {(['input_units', 'output_units', 'tool_units'] as const).map((key) => (
          <fieldset className="grid gap-3 sm:grid-cols-2" key={key}>
            <legend>{t('field.' + key)}</legend>
            {(['min', 'max'] as const).map((range) => {
              const units = value.estimate[key];
              return (
                <label className="grid gap-1" key={range}>
                  {t('field.' + range)}
                  <input
                    type="number"
                    min={0}
                    max={10000000}
                    value={units?.[range] ?? ''}
                    onChange={(event) =>
                      patch('estimate', {
                        ...value.estimate,
                        [key]: event.target.value
                          ? {
                              min: units?.min ?? 0,
                              max: units?.max ?? 0,
                              [range]: event.target.valueAsNumber,
                            }
                          : null,
                      })
                    }
                  />
                </label>
              );
            })}
          </fieldset>
        ))}
      </div>
      <label className="grid gap-1">
        {t('field.description')}
        <textarea
          required
          value={value.description}
          onChange={(event) => patch('description', event.target.value)}
        />
      </label>
      <label className="grid gap-1">
        {t('field.criteria')}
        <textarea
          required
          value={value.criteria.join('\n')}
          onChange={(event) => patch('criteria', event.target.value.split('\n'))}
        />
      </label>
      <label className="grid gap-1">
        {t('paths')}
        <textarea
          value={value.paths.join('\n')}
          onChange={(event) => patch('paths', event.target.value.split('\n'))}
        />
      </label>
      {remove && (
        <Button type="button" variant="secondary" className="justify-self-start" onClick={remove}>
          <Glyph name="Minus" size={16} /> {t('removeStep')}
        </Button>
      )}
      <label className="grid gap-1">
        {t('handoff.requiredFiles')}
        <textarea
          value={value.required_artifacts?.join('\n') ?? ''}
          onChange={(event) => patch('required_artifacts', event.target.value.split('\n'))}
        />
      </label>
    </fieldset>
  );
}
