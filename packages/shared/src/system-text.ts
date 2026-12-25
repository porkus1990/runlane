/**
 * Texts that Runlane itself writes (comments, log lines, open points): a fixed code plus checked
 * parameters, so that each reader gets them in their own language. The German rendering is stored
 * next to them as the fallback for older data and for everything that reads plain text.
 *
 * Parameters come partly from agents, errors and file names: they are cut to a maximum length and
 * only ever inserted as text.
 */
import { z } from 'zod';
import { SYSTEM_CATALOG } from './system-catalog.ts';

export type Locale = 'de' | 'en';
export const LOCALES = ['de', 'en'] as const;
export const localeSchema = z.enum(LOCALES);

export type SystemCode = keyof typeof SYSTEM_CATALOG;

/** `reason` and `error` carry a known code and the German words to fall back on. */
export type SystemParam =
  | string
  | number
  | SystemText
  | SystemText[]
  | { reason: string; text: string }
  | { error: string; text: string };

export interface SystemText {
  code: SystemCode;
  params?: Record<string, SystemParam>;
}

/** How a parameter is checked and inserted. `list` joins with new lines, `commas` with ", ". */
export type ParamKind =
  'text' | 'line' | 'number' | 'url' | 'time' | 'reason' | 'error' | 'nested' | 'list' | 'commas';

export interface CatalogEntry {
  de: string;
  en: string;
  params?: Record<string, ParamKind>;
  /** What follows the first blank line of the stored text is free text (Markdown, as before). */
  rest?: true;
  /** A headline that is bold in the stored Markdown. */
  bold?: true;
}

const MAX_TEXT = 4000;
const MAX_LINE = 500;
const MAX_ITEMS = 100;
const MAX_DEPTH = 3;

const cut = (max: number) => (value: string) =>
  value.length > max ? value.slice(0, max - 1) + '…' : value;
const text = z.string().transform(cut(MAX_TEXT));
const line = z.string().transform((value) => cut(MAX_LINE)(value.replace(/\s*[\r\n]+\s*/g, ' ')));

function paramSchema(kind: ParamKind, depth: number): z.ZodType {
  switch (kind) {
    case 'text':
      return text;
    case 'line':
    case 'time':
    case 'url':
      return line;
    case 'number':
      return z.number().finite();
    case 'reason':
      // A known reason code, or a text Runlane wrote itself.
      return z.union([z.strictObject({ reason: line, text }), nested(depth + 1)]);
    case 'error':
      return z.strictObject({ error: line, text });
    case 'nested':
      return nested(depth + 1);
    case 'list':
    case 'commas':
      return z
        .array(z.unknown())
        .transform((items) => items.slice(0, MAX_ITEMS))
        .pipe(z.array(nested(depth + 1)));
  }
}

const isCode = (code: unknown): code is SystemCode =>
  typeof code === 'string' && Object.hasOwn(SYSTEM_CATALOG, code);

function nested(depth: number): z.ZodType<SystemText> {
  return z.unknown().transform((value, context) => {
    const parsed = depth <= MAX_DEPTH ? check(value, depth) : null;
    if (parsed) return parsed;
    context.addIssue({ code: 'custom', message: 'Invalid system text' });
    return z.NEVER;
  });
}

function check(value: unknown, depth: number): SystemText | null {
  if (!value || typeof value !== 'object') return null;
  const { code, params } = value as { code?: unknown; params?: unknown };
  if (!isCode(code)) return null;
  const kinds = (SYSTEM_CATALOG[code] as CatalogEntry).params ?? {};
  const shape = Object.fromEntries(
    Object.entries(kinds).map(([name, kind]) => [name, paramSchema(kind, depth).optional()]),
  );
  const parsed = z.strictObject(shape).safeParse(params ?? {});
  if (!parsed.success) return null;
  return Object.keys(parsed.data).length
    ? { code, params: parsed.data as Record<string, SystemParam> }
    : { code };
}

/** The checked text, or `null` for an unknown code or parameters that do not fit it. */
export const parseSystemText = (value: unknown): SystemText | null => check(value, 1);

export interface Segment {
  text: string;
  /** Set for web addresses, which a view may show as a link. */
  url?: true;
}

export interface Translators {
  reason?: (reason: string, fallback: string) => string;
  error?: (error: string, fallback: string) => string;
  time?: (value: string) => string;
}

/** The text in pieces: the fixed words of the catalogue and the parameters, never markup. */
export function systemSegments(
  locale: Locale,
  value: SystemText,
  translate: Translators = {},
): Segment[] {
  const entry = SYSTEM_CATALOG[value.code] as CatalogEntry;
  return entry[locale].split(/\{\{(\w+)\}\}/).flatMap((part, index): Segment[] => {
    if (index % 2 === 0) return part ? [{ text: part }] : [];
    const param = value.params?.[part];
    const kind = entry.params?.[part];
    if (param === undefined || !kind) return [];
    if (Array.isArray(param)) {
      return param.flatMap((item, i) => [
        ...(i ? [{ text: kind === 'commas' ? ', ' : '\n' }] : []),
        ...systemSegments(locale, item, translate),
      ]);
    }
    if (typeof param !== 'object') {
      if (kind === 'url' && /^https?:\/\/\S+$/.test(String(param)))
        return [{ text: String(param), url: true }];
      if (kind === 'time') return [{ text: translate.time?.(String(param)) ?? String(param) }];
      return [{ text: String(param) }];
    }
    if ('code' in param) return systemSegments(locale, param, translate);
    if ('reason' in param)
      return [{ text: translate.reason?.(param.reason, param.text) ?? param.text }];
    return [{ text: translate.error?.(param.error, param.text) ?? param.text }];
  });
}

/** Whether a code's headline is followed by free text, and whether it is set in bold. */
export const systemEntry = (code: SystemCode): Pick<CatalogEntry, 'rest' | 'bold'> =>
  SYSTEM_CATALOG[code] as CatalogEntry;

export const renderSystemText = (
  locale: Locale,
  value: SystemText,
  translate?: Translators,
): string =>
  systemSegments(locale, value, translate)
    .map((s) => s.text)
    .join('');

/** An error whose message Runlane wrote itself: the run log can show it in every language. */
export class SystemError extends Error {
  readonly text: SystemText;

  constructor(code: SystemCode, params?: Record<string, SystemParam>, options?: ErrorOptions) {
    const value: SystemText = { code, ...(params ? { params } : {}) };
    super(renderSystemText('de', parseSystemText(value) ?? value), options);
    this.text = value;
  }
}

/** A log line of a run; `message` keeps the German words for older readers. */
export function systemLog(
  level: 'debug' | 'info' | 'warn' | 'error',
  code: SystemCode,
  params?: Record<string, SystemParam>,
) {
  const value: SystemText = { code, ...(params ? { params } : {}) };
  const clean = parseSystemText(value) ?? value;
  return {
    type: 'log' as const,
    payload: {
      level,
      message: renderSystemText('de', clean),
      code: clean.code,
      ...(clean.params ? { params: clean.params as Record<string, unknown> } : {}),
    },
  };
}

/** A log line for any error: with its code if it carries one, else its own words. */
export function errorLog(level: 'warn' | 'error', error: unknown) {
  const own = parseSystemText((error as { text?: unknown }).text);
  if (own) return systemLog(level, own.code, own.params);
  return { type: 'log' as const, payload: { level, message: (error as Error).message } };
}
