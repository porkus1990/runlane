import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { FieldError, FieldSpec, FormValues } from '../../sync/schema-form.ts';

const input = 'min-h-11 w-full min-w-0 rounded-control border border-border bg-bg px-3';

function Control({
  spec,
  error,
  hint,
  children,
}: {
  spec: FieldSpec;
  error: FieldError | undefined;
  hint?: string;
  children: (props: { id: string; describedBy: string | undefined; invalid: boolean }) => ReactNode;
}) {
  const { t } = useTranslation('sync');
  const id = useId();
  const description = [spec.description, hint].filter(Boolean).join(' ');
  const describedBy =
    [description ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') ||
    undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {spec.title}
        {spec.required && <span className="text-muted"> {t('common.required')}</span>}
      </label>
      {children({ id, describedBy, invalid: Boolean(error) })}
      {description && (
        <p id={`${id}-hint`} className="text-sm text-muted">
          {description}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger">
          {t(`form.errors.${error.code}`, { limit: error.limit })}
        </p>
      )}
    </div>
  );
}

/** Form for the configuration of a connector, generated from its JSON Schema (see `sync/schema-form.ts`). */
export function SchemaForm({
  specs,
  values,
  errors,
  onChange,
  path = '',
}: {
  specs: FieldSpec[];
  values: FormValues;
  errors: Record<string, FieldError>;
  onChange: (values: FormValues) => void;
  path?: string;
}) {
  const { t } = useTranslation('sync');
  const set = (key: string, value: FormValues[string]) => onChange({ ...values, [key]: value });
  return (
    <div className="flex flex-col gap-3">
      {specs.map((spec) => {
        const at = path ? `${path}.${spec.key}` : spec.key;
        const error = errors[at];
        const raw = values[spec.key];
        if (spec.kind === 'object') {
          return (
            <fieldset
              key={spec.key}
              className="flex flex-col gap-3 rounded-control border border-border p-3"
            >
              <legend className="px-1 text-sm font-medium">{spec.title}</legend>
              {spec.description && <p className="text-sm text-muted">{spec.description}</p>}
              <SchemaForm
                specs={spec.children}
                values={(typeof raw === 'object' ? raw : {}) as FormValues}
                errors={errors}
                path={at}
                onChange={(inner) => set(spec.key, inner)}
              />
            </fieldset>
          );
        }
        if (spec.kind === 'boolean') {
          return (
            <Control key={spec.key} spec={{ ...spec, required: false }} error={error}>
              {({ id, describedBy }) => (
                <div className="flex min-h-11 items-center gap-3">
                  <input
                    id={id}
                    type="checkbox"
                    className="size-5"
                    checked={raw === true}
                    aria-describedby={describedBy}
                    onChange={(e) => set(spec.key, e.target.checked)}
                  />
                </div>
              )}
            </Control>
          );
        }
        return (
          <Control
            key={spec.key}
            spec={spec}
            error={error}
            hint={
              spec.kind === 'string_list'
                ? t('form.listHint')
                : spec.kind === 'json'
                  ? t('form.jsonHint')
                  : undefined
            }
          >
            {({ id, describedBy, invalid }) => {
              const common = {
                id,
                'aria-describedby': describedBy,
                'aria-invalid': invalid || undefined,
                'aria-required': spec.required || undefined,
              };
              const value = typeof raw === 'string' ? raw : '';
              if (spec.kind === 'enum') {
                return (
                  <select
                    {...common}
                    className={input}
                    value={value}
                    onChange={(e) => set(spec.key, e.target.value)}
                  >
                    <option value="">{t('form.choose')}</option>
                    {spec.enumValues.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                );
              }
              if (spec.kind === 'string_list' || spec.kind === 'json') {
                return (
                  <textarea
                    {...common}
                    className={`${input} py-2 font-mono text-sm`}
                    rows={3}
                    value={value}
                    onChange={(e) => set(spec.key, e.target.value)}
                  />
                );
              }
              return (
                <input
                  {...common}
                  className={input}
                  type="text"
                  inputMode={
                    spec.kind === 'number' ? (spec.integer ? 'numeric' : 'decimal') : undefined
                  }
                  value={value}
                  onChange={(e) => set(spec.key, e.target.value)}
                />
              );
            }}
          </Control>
        );
      })}
    </div>
  );
}
