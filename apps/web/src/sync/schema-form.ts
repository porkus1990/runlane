/**
 * Small form generator for the JSON Schema of a connector configuration (`GET /api/sync/connectors`).
 * Supported: string, number/integer, boolean, enum, array of string, nested object. Anything else becomes a
 * raw JSON field. The server checks the configuration again; this only guides the input.
 */

export type FieldKind =
  'string' | 'number' | 'boolean' | 'enum' | 'string_list' | 'object' | 'json';

export interface FieldSpec {
  /** Property name inside its parent object. */
  key: string;
  kind: FieldKind;
  title: string;
  description: string | null;
  required: boolean;
  integer: boolean;
  nullable: boolean;
  enumValues: string[];
  min: number | null;
  max: number | null;
  minLength: number | null;
  maxLength: number | null;
  pattern: string | null;
  defaultValue: unknown;
  children: FieldSpec[];
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const num = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const text = (value: unknown) => (typeof value === 'string' && value !== '' ? value : null);

/** `anyOf: [X, {type: null}]` (nullable) is reduced to X. */
function unwrap(schema: Json): { schema: Json; nullable: boolean } {
  const variants = schema['anyOf'] ?? schema['oneOf'];
  if (Array.isArray(variants)) {
    const real = variants.filter((v) => !(isRecord(v) && v['type'] === 'null'));
    if (real.length === 1 && isRecord(real[0])) {
      return { schema: { ...real[0], ...omit(schema, ['anyOf', 'oneOf']) }, nullable: true };
    }
  }
  return { schema, nullable: false };
}

function omit(value: Json, keys: string[]): Json {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

function specOf(key: string, raw: unknown, required: boolean): FieldSpec {
  const { schema, nullable } = unwrap(isRecord(raw) ? raw : {});
  const base: FieldSpec = {
    key,
    kind: 'json',
    title: text(schema['title']) ?? key,
    description: text(schema['description']),
    required: required && schema['default'] === undefined,
    integer: false,
    nullable,
    enumValues: [],
    min: num(schema['minimum']),
    max: num(schema['maximum']),
    minLength: num(schema['minLength']),
    maxLength: num(schema['maxLength']),
    pattern: text(schema['pattern']),
    defaultValue: schema['default'],
    children: [],
  };
  const options = Array.isArray(schema['enum']) ? schema['enum'] : null;
  if (options && options.length > 0 && options.every((o) => typeof o === 'string')) {
    return { ...base, kind: 'enum', enumValues: options as string[] };
  }
  if (typeof schema['const'] === 'string') {
    return { ...base, kind: 'enum', enumValues: [schema['const']] };
  }
  switch (schema['type']) {
    case 'string':
      return { ...base, kind: 'string' };
    case 'number':
      return { ...base, kind: 'number' };
    case 'integer':
      return { ...base, kind: 'number', integer: true };
    case 'boolean':
      return { ...base, kind: 'boolean' };
    case 'array': {
      const items = isRecord(schema['items']) ? schema['items'] : {};
      return items['type'] === 'string' && !Array.isArray(items['enum'])
        ? { ...base, kind: 'string_list' }
        : base;
    }
    case 'object': {
      const props = schema['properties'];
      if (!isRecord(props) || Object.keys(props).length === 0) return base;
      return { ...base, kind: 'object', children: specsOf(schema) };
    }
    default:
      return base;
  }
}

/** Fields of an object schema in declared order. */
export function specsOf(schema: unknown): FieldSpec[] {
  if (!isRecord(schema) || !isRecord(schema['properties'])) return [];
  const required = Array.isArray(schema['required']) ? schema['required'] : [];
  return Object.entries(schema['properties']).map(([key, value]) =>
    specOf(key, value, required.includes(key)),
  );
}

/** Raw state of the form: strings for text-like inputs, booleans for checkboxes, nested for objects. */
export type FormValues = { [key: string]: string | boolean | FormValues };

const show = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';

/** Form state from a stored configuration (or defaults for a new source). */
export function initialValues(specs: FieldSpec[], stored: unknown = {}): FormValues {
  const source = isRecord(stored) ? stored : {};
  const values: FormValues = {};
  for (const spec of specs) {
    const present = source[spec.key] !== undefined ? source[spec.key] : spec.defaultValue;
    switch (spec.kind) {
      case 'boolean':
        values[spec.key] = present === true;
        break;
      case 'object':
        values[spec.key] = initialValues(spec.children, present);
        break;
      case 'string_list':
        values[spec.key] = Array.isArray(present) ? present.map(show).join('\n') : '';
        break;
      case 'json':
        values[spec.key] = present === undefined ? '' : JSON.stringify(present);
        break;
      default:
        values[spec.key] = show(present);
    }
  }
  return values;
}

export type FieldErrorCode =
  | 'required'
  | 'number'
  | 'integer'
  | 'min'
  | 'max'
  | 'minLength'
  | 'maxLength'
  | 'pattern'
  | 'enum'
  | 'json';

export interface FieldError {
  code: FieldErrorCode;
  /** Bound for `min`, `max`, `minLength`, `maxLength`. */
  limit?: number;
}

export interface BuildResult {
  config: Record<string, unknown>;
  /** Errors by field path (`a.b`). */
  errors: Record<string, FieldError>;
}

/** Validated configuration from the form state; empty optional fields are left out. */
export function buildConfig(specs: FieldSpec[], values: FormValues, path = ''): BuildResult {
  const config: Record<string, unknown> = {};
  const errors: Record<string, FieldError> = {};
  for (const spec of specs) {
    const at = path ? `${path}.${spec.key}` : spec.key;
    const raw = values[spec.key];
    const fail = (error: FieldError) => {
      errors[at] = error;
    };
    switch (spec.kind) {
      case 'boolean': {
        if (raw === true || spec.defaultValue !== undefined || spec.required)
          config[spec.key] = raw === true;
        break;
      }
      case 'object': {
        const inner = buildConfig(spec.children, (isRecord(raw) ? raw : {}) as FormValues, at);
        Object.assign(errors, inner.errors);
        if (Object.keys(inner.config).length > 0 || spec.required) config[spec.key] = inner.config;
        break;
      }
      case 'string_list': {
        const lines = String(raw ?? '')
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean);
        if (lines.length === 0) {
          if (spec.required) fail({ code: 'required' });
        } else config[spec.key] = lines;
        break;
      }
      case 'json': {
        const value = String(raw ?? '').trim();
        if (value === '') {
          if (spec.required) fail({ code: 'required' });
          break;
        }
        try {
          config[spec.key] = JSON.parse(value) as unknown;
        } catch {
          fail({ code: 'json' });
        }
        break;
      }
      default: {
        const value = String(raw ?? '').trim();
        if (value === '') {
          if (spec.required) fail({ code: 'required' });
          break;
        }
        const error = checkScalar(spec, value);
        if (error) fail(error);
        else config[spec.key] = spec.kind === 'number' ? Number(value) : value;
      }
    }
  }
  return { config, errors };
}

function checkScalar(spec: FieldSpec, value: string): FieldError | null {
  if (spec.kind === 'enum') return spec.enumValues.includes(value) ? null : { code: 'enum' };
  if (spec.kind === 'number') {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return { code: 'number' };
    if (spec.integer && !Number.isInteger(parsed)) return { code: 'integer' };
    if (spec.min !== null && parsed < spec.min) return { code: 'min', limit: spec.min };
    if (spec.max !== null && parsed > spec.max) return { code: 'max', limit: spec.max };
    return null;
  }
  if (spec.minLength !== null && value.length < spec.minLength)
    return { code: 'minLength', limit: spec.minLength };
  if (spec.maxLength !== null && value.length > spec.maxLength)
    return { code: 'maxLength', limit: spec.maxLength };
  if (spec.pattern !== null) {
    try {
      if (!new RegExp(spec.pattern, 'u').test(value)) return { code: 'pattern' };
    } catch {
      // A pattern the browser cannot read is left to the server.
    }
  }
  return null;
}
