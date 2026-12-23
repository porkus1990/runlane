import { describe, expect, test } from 'vitest';
import { buildConfig, initialValues, specsOf, type FormValues } from './schema-form.ts';

/** Same shape as `z.toJSONSchema` of a strict object produces on the server. */
const json = {
  type: 'object',
  properties: {
    repository: { type: 'string', minLength: 3, maxLength: 40 },
    branch: { type: 'string', default: 'main' },
    pageSize: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
    ratio: { type: 'number', minimum: 0, maximum: 1 },
    format: { type: 'string', enum: ['json', 'yaml'] },
    recursive: { type: 'boolean' },
    paths: { type: 'array', items: { type: 'string' } },
    nested: {
      type: 'object',
      properties: { depth: { type: 'integer' }, name: { type: 'string' } },
      additionalProperties: false,
    },
    note: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    tuple: { anyOf: [{ type: 'string' }, { type: 'number' }] },
  },
  required: ['repository', 'branch', 'pageSize', 'format'],
  additionalProperties: false,
};

describe('specsOf', () => {
  const specs = specsOf(json);
  const byKey = Object.fromEntries(specs.map((s) => [s.key, s]));

  test('maps every supported type', () => {
    expect(byKey['repository']).toMatchObject({
      kind: 'string',
      required: true,
      minLength: 3,
      maxLength: 40,
    });
    expect(byKey['pageSize']).toMatchObject({ kind: 'number', integer: true, min: 1, max: 100 });
    expect(byKey['ratio']).toMatchObject({ kind: 'number', integer: false, required: false });
    expect(byKey['format']).toMatchObject({
      kind: 'enum',
      enumValues: ['json', 'yaml'],
      required: true,
    });
    expect(byKey['recursive']?.kind).toBe('boolean');
    expect(byKey['paths']?.kind).toBe('string_list');
    expect(byKey['nested']?.kind).toBe('object');
    expect(byKey['nested']?.children.map((c) => c.key)).toEqual(['depth', 'name']);
    expect(byKey['note']).toMatchObject({ kind: 'string', nullable: true });
  });

  test('a field with a default is not required; unknown shapes become raw JSON', () => {
    expect(byKey['branch']).toMatchObject({ required: false, defaultValue: 'main' });
    expect(byKey['tuple']?.kind).toBe('json');
  });

  test('empty or foreign input yields no fields', () => {
    expect(specsOf(null)).toEqual([]);
    expect(specsOf({ type: 'object' })).toEqual([]);
  });
});

describe('initialValues and buildConfig', () => {
  const specs = specsOf(json);
  const filled = (patch: Partial<FormValues> = {}): FormValues => ({
    ...initialValues(specs),
    repository: 'owner/repo',
    format: 'json',
    ...patch,
  });

  test('defaults are prefilled and a minimal form builds a config', () => {
    const start = initialValues(specs);
    expect(start['branch']).toBe('main');
    expect(start['pageSize']).toBe('50');
    const result = buildConfig(specs, filled());
    expect(result.errors).toEqual({});
    expect(result.config).toEqual({
      repository: 'owner/repo',
      branch: 'main',
      pageSize: 50,
      format: 'json',
    });
  });

  test('required fields are reported', () => {
    const result = buildConfig(specs, initialValues(specs));
    expect(result.errors['repository']).toEqual({ code: 'required' });
    expect(result.errors['format']).toEqual({ code: 'required' });
  });

  test('numbers: not a number, not an integer, bounds', () => {
    const code = (value: string) =>
      buildConfig(specs, filled({ pageSize: value })).errors['pageSize'];
    expect(code('abc')).toEqual({ code: 'number' });
    expect(code('1.5')).toEqual({ code: 'integer' });
    expect(code('0')).toEqual({ code: 'min', limit: 1 });
    expect(code('101')).toEqual({ code: 'max', limit: 100 });
    expect(code('7')).toBeUndefined();
  });

  test('strings: length, enum', () => {
    expect(buildConfig(specs, filled({ repository: 'ab' })).errors['repository']).toEqual({
      code: 'minLength',
      limit: 3,
    });
    expect(buildConfig(specs, filled({ repository: 'x'.repeat(41) })).errors['repository']).toEqual(
      { code: 'maxLength', limit: 40 },
    );
    expect(buildConfig(specs, filled({ format: 'toml' })).errors['format']).toEqual({
      code: 'enum',
    });
  });

  test('boolean, list and nested object', () => {
    const result = buildConfig(
      specs,
      filled({
        recursive: true,
        paths: ' a/*.json \n\nb/*.json',
        nested: { depth: '2', name: '' },
      }),
    );
    expect(result.errors).toEqual({});
    expect(result.config).toMatchObject({
      recursive: true,
      paths: ['a/*.json', 'b/*.json'],
      nested: { depth: 2 },
    });
    expect(result.config['nested']).not.toHaveProperty('name');
    const bad = buildConfig(specs, filled({ nested: { depth: 'x', name: '' } }));
    expect(bad.errors['nested.depth']).toEqual({ code: 'number' });
  });

  test('raw JSON fields are parsed; broken JSON is an error', () => {
    expect(buildConfig(specs, filled({ tuple: '"a"' })).config['tuple']).toBe('a');
    expect(buildConfig(specs, filled({ tuple: '{' })).errors['tuple']).toEqual({ code: 'json' });
  });

  test('stored configuration is shown again', () => {
    const values = initialValues(specs, {
      repository: 'a/b',
      paths: ['x', 'y'],
      recursive: true,
      nested: { depth: 3 },
    });
    expect(values).toMatchObject({
      repository: 'a/b',
      paths: 'x\ny',
      recursive: true,
      nested: { depth: '3' },
    });
  });

  test('empty optional values stay out of the config', () => {
    const { config } = buildConfig(specs, filled());
    expect(config).not.toHaveProperty('ratio');
    expect(config).not.toHaveProperty('paths');
    expect(config).not.toHaveProperty('recursive');
  });
});
