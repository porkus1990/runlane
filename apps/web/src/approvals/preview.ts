/**
 * How a request is shown. Whatever a renderer does not show in its own place ends up in "more
 * fields": a decision covers the whole call, so nothing of it may stay invisible.
 */
export type Kind = 'email' | 'event' | 'diff' | 'text' | 'json';

export interface Field {
  /** Translation key under `field.`. */
  label: string;
  /** Key in the input. */
  key: string;
  readOnly?: true;
}

export interface Preview {
  kind: Kind;
  fields: (Field & { value: string })[];
  /** Mail text, description, diff or plan. */
  body: { key: string; value: string } | null;
  rest: Record<string, unknown>;
}

const LAYOUT: Record<'email' | 'event', { fields: Record<string, string[]>; body: string[] }> = {
  email: {
    fields: {
      from: ['from'],
      to: ['to', 'recipient', 'recipients'],
      cc: ['cc'],
      bcc: ['bcc'],
      subject: ['subject'],
      thread_id: ['thread_id'],
      draft_id: ['draft_id'],
    },
    body: ['body', 'text', 'message'],
  },
  event: {
    fields: {
      title: ['title', 'summary'],
      start: ['start'],
      end: ['end'],
      time_zone: ['time_zone'],
      calendar_id: ['calendar_id'],
      location: ['location'],
      attendees: ['attendees'],
    },
    body: ['description'],
  },
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string | number | (string | number)[] =>
  typeof value === 'string' ||
  typeof value === 'number' ||
  (Array.isArray(value) && value.every((v) => typeof v === 'string' || typeof v === 'number'));

const show = (value: string | number | (string | number)[]) =>
  Array.isArray(value) ? value.join(', ') : String(value);

export function preview(request: Record<string, unknown>): Preview {
  const format = String(request.preview ?? 'json');
  // A plugin call has `input`; a request of the agent has `text` and `details`.
  const isCall = typeof request.tool === 'string';
  const source = isCall ? request.input : request.details;
  const rest: Record<string, unknown> = isRecord(source) ? { ...source } : {};
  const take = (keys: string[]) => {
    const key = keys.find((k) => Object.hasOwn(rest, k) && isText(rest[k]));
    if (key === undefined) return null;
    const value = show(rest[key] as string);
    delete rest[key];
    return { key, value };
  };
  const result: Preview = { kind: 'json', fields: [], body: null, rest };

  if (format === 'email' || format === 'event') {
    result.kind = format;
    const layout = LAYOUT[format];
    for (const [label, keys] of Object.entries(layout.fields)) {
      const found = take(keys);
      if (found) result.fields.push({ label, ...found });
    }
    if (format === 'event') addEventDuration(result);
    result.body = take(layout.body);
  } else if (format === 'diff') {
    result.body = take(['diff', 'patch']);
    if (result.body) result.kind = 'diff';
  }
  if (!isCall && typeof request.text === 'string' && request.text) {
    // The agent's own words: the plan, or what it says about the diff.
    if (result.body) result.fields.push({ label: 'text', key: 'text', value: request.text });
    else {
      result.kind = 'text';
      result.body = { key: 'text', value: request.text };
    }
  }
  return result;
}

function addEventDuration(result: Preview) {
  const start = result.fields.find((field) => field.key === 'start')?.value;
  const end = result.fields.find((field) => field.key === 'end')?.value;
  const fullDate = /^\d{4}-\d{2}-\d{2}$/;
  const offset = /(?:Z|[+-]\d{2}:\d{2})$/;
  if (!start || !end) return;
  const allDay = fullDate.test(start) && fullDate.test(end);
  if (!allDay && !(offset.test(start) && offset.test(end))) return;
  const duration = Date.parse(end) - Date.parse(start);
  if (!(duration > 0)) return;
  result.fields.push({
    label: allDay ? 'duration_days' : 'duration_minutes',
    key: 'event_duration',
    value: String(duration / (allDay ? 86_400_000 : 60_000)),
    readOnly: true,
  });
}

/** The input with the edited values; lists stay lists. */
export function edited(
  input: Record<string, unknown>,
  values: Record<string, string>,
): Record<string, unknown> {
  const next = { ...input };
  for (const [key, value] of Object.entries(values)) {
    next[key] = Array.isArray(input[key])
      ? value
          .split(',')
          .map((part) => part.trim())
          .filter(Boolean)
      : typeof input[key] === 'number' && value.trim() !== '' && !Number.isNaN(Number(value))
        ? Number(value)
        : value;
  }
  return next;
}
