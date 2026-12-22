import { describe, expect, test } from 'vitest';
import { edited, preview } from './preview.ts';

describe('preview', () => {
  test('a mail shows every field, unknown ones too', () => {
    const input = {
      to: ['a@x.de', 'b@x.de'],
      subject: 'Hallo',
      body: 'Text',
      attach: ['c.pdf'],
      thread_id: 'fixture-thread',
      draft_id: 'fixture-draft',
    };
    const shown = preview({ tool: 'gmail.send', preview: 'email', input });
    expect(shown.fields.map((f) => [f.label, f.value])).toEqual([
      ['to', 'a@x.de, b@x.de'],
      ['subject', 'Hallo'],
      ['thread_id', 'fixture-thread'],
      ['draft_id', 'fixture-draft'],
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

test('shows the event time zone, attendees and elapsed minutes across a clock change', () => {
  const shown = preview({
    tool: 'google-calendar.create_event',
    preview: 'event',
    input: {
      title: 'Calendar fixture',
      start: '2026-10-25T02:10:00+02:00',
      end: '2026-10-25T02:40:00+01:00',
      time_zone: 'Europe/Berlin',
      attendees: ['participant@example.org'],
    },
  });
  expect(shown.fields).toEqual(
    expect.arrayContaining([
      { label: 'time_zone', key: 'time_zone', value: 'Europe/Berlin' },
      { label: 'attendees', key: 'attendees', value: 'participant@example.org' },
      { label: 'duration_minutes', key: 'event_duration', value: '90', readOnly: true },
    ]),
  );
});
