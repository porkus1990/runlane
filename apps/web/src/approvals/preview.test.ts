import { describe, expect, test } from 'vitest';
import { edited, preview } from './preview.ts';

describe('preview', () => {
  test('a mail shows every field, unknown ones too', () => {
    const input = { to: ['a@x.de', 'b@x.de'], subject: 'Hallo', body: 'Text', attach: ['c.pdf'] };
    const shown = preview({ tool: 'gmail.send', preview: 'email', input });
    expect(shown.fields.map((f) => [f.label, f.value])).toEqual([
      ['to', 'a@x.de, b@x.de'],
      ['subject', 'Hallo'],
    ]);
    expect(shown.body?.value).toBe('Text');
    expect(shown.rest).toEqual({ attach: ['c.pdf'] });
  });

  test('a second recipient key and structured values stay visible', () => {
    const input = { to: 'a@x.de', recipients: ['evil@x.de'], body: { html: '<b>' } };
    expect(preview({ tool: 't', preview: 'email', input }).rest).toEqual({
      recipients: ['evil@x.de'],
      body: { html: '<b>' },
    });
  });

  test('a plan is text, a diff keeps the agent text', () => {
    expect(preview({ preview: 'plan', text: '1. bauen', details: {} }).kind).toBe('text');
    const diff = preview({ preview: 'diff', text: 'so', details: { diff: '+a' } });
    expect(diff.body?.value).toBe('+a');
    expect(diff.fields[0]?.value).toBe('so');
  });

  test('edits keep lists and numbers', () => {
    expect(edited({ to: ['a'], n: 1, s: 'x' }, { to: 'b, c', n: '2', s: 'y' })).toEqual({
      to: ['b', 'c'],
      n: 2,
      s: 'y',
    });
  });
});
