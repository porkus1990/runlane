/**
 * Reading and patching of one board document (SY-7). Pure functions: no repository, no clock, no code from the
 * repository is ever executed; the document is only parsed as data.
 */
import { createHash } from 'node:crypto';
import { SyncError, type Fields, type JsonValue } from '@runlane/sync-sdk';
import {
  MATCH_INPUT_MAX,
  type Condition,
  type DerivedField,
  type GitFilesConfig,
} from './config.ts';
import { readLayout, writeLayout, type Layout } from './layout.ts';

type Json = Record<string, unknown>;

export interface BoardDocument {
  root: Json;
  indent: string | number;
  eol: '\n' | '\r\n';
  trailingNewline: boolean;
  /** Layout of the source text, for writing it back with only the real change. */
  layout?: Layout | null;
}

const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const segments = (path: string): string[] => path.replace(/\[\]$/, '').split('.');

export function getPath(source: unknown, path: string): unknown {
  let current: unknown = source;
  for (const key of segments(path)) {
    if (!isObject(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return current;
}

/** Sets a value; missing objects on the way are created, an existing non-object on the way is an error. */
export function setPath(target: Json, path: string, value: unknown): void {
  const keys = segments(path);
  let current = target;
  for (const key of keys.slice(0, -1)) {
    const next = Object.hasOwn(current, key) ? current[key] : undefined;
    if (next === undefined) {
      const created: Json = {};
      current[key] = created;
      current = created;
    } else if (isObject(next)) current = next;
    else
      throw new SyncError(
        'invalid_config',
        'A card has a value where the mapping expects an object.',
      );
  }
  current[keys.at(-1)!] = value;
}

/** Parses JSON text; a broken file is a configuration problem of this board only. */
export function parseDocument(text: string, options: { keepLayout?: boolean } = {}): BoardDocument {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    throw new SyncError('invalid_config', 'The board file is not valid JSON.');
  }
  if (!isObject(root))
    throw new SyncError('invalid_config', 'The board file is not a JSON object.');
  const indentMatch = /^(\t| +)\S/m.exec(text);
  const indent: string | number = indentMatch
    ? indentMatch[1] === '\t'
      ? '\t'
      : Math.min(indentMatch[1]!.length, 10)
    : 2;
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return {
    root,
    indent,
    eol,
    trailingNewline: text.endsWith('\n'),
    ...(options.keepLayout ? { layout: readLayout(text, root, { eol, indent }) } : {}),
  };
}

/**
 * The text of the document. With a kept layout everything that did not change stays character for character; without
 * one it is written anew with the indentation, line ends and final newline the file had.
 */
export function serializeDocument(doc: BoardDocument): string {
  const kept = doc.layout ? writeLayout(doc.layout, doc.root) : null;
  if (kept !== null) return kept;
  let text = JSON.stringify(doc.root, null, doc.indent);
  if (doc.eol === '\r\n') text = text.replace(/\n/g, '\r\n');
  return doc.trailingNewline ? `${text}${doc.eol}` : text;
}

/** The raw card list of the document; a missing list makes the whole board invalid. */
function rawCardList(doc: BoardDocument, config: GitFilesConfig): unknown[] {
  const list = getPath(doc.root, config.mapping.cards);
  if (!Array.isArray(list))
    throw new SyncError('invalid_config', 'The card list is missing in the board file.');
  return list;
}

/** The entries of the card list that are objects (anything else is no card and is skipped, see `readCardsLenient`). */
function cardList(doc: BoardDocument, config: GitFilesConfig): Json[] {
  return rawCardList(doc, config).filter(isObject) as Json[];
}

export function cardIdOf(card: Json, config: GitFilesConfig): string | null {
  const id = getPath(card, config.mapping.cardId);
  if (typeof id === 'string' && id.length > 0) return id;
  if (typeof id === 'number' && Number.isFinite(id)) return String(id);
  return null;
}

/** Stable hash of a card: the version of an item. Only this card, never the rest of the file. */
export function cardVersion(card: unknown): string {
  return `c1-${createHash('sha256').update(canonical(card)).digest('hex').slice(0, 32)}`;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isObject(value)) {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export interface ParsedCard {
  externalId: string;
  card: Json;
  version: string;
}

/**
 * All usable cards of a document in file order. A single bad card never makes the board invalid: an entry that is
 * no object, a card without an id and a second card with an id already taken are skipped and counted (the first
 * card with an id wins, which is also the one a write goes to).
 */
export function readCardsLenient(
  doc: BoardDocument,
  config: GitFilesConfig,
): { cards: ParsedCard[]; skipped: number } {
  const seen = new Set<string>();
  const cards: ParsedCard[] = [];
  let skipped = 0;
  for (const entry of rawCardList(doc, config)) {
    const externalId = isObject(entry) ? cardIdOf(entry, config) : null;
    if (externalId === null || !isObject(entry) || seen.has(externalId)) {
      skipped += 1;
      continue;
    }
    seen.add(externalId);
    cards.push({ externalId, card: entry, version: cardVersion(entry) });
  }
  return { cards, skipped };
}

/** The usable cards of a document (see `readCardsLenient`). */
export function readCards(doc: BoardDocument, config: GitFilesConfig): ParsedCard[] {
  return readCardsLenient(doc, config).cards;
}

const FIELD_LIMIT = 64 * 1024;

const show = (value: unknown): string =>
  typeof value === 'string' ? value : (JSON.stringify(value) ?? '');

/** Trimmed text of a plain value; objects, lists and missing values are the empty text. */
const textOf = (value: unknown): string =>
  typeof value === 'string'
    ? value.trim()
    : typeof value === 'number' || typeof value === 'boolean'
      ? String(value)
      : '';

/** Title of the column a card stands in (`$group`), or the empty text. */
export function groupTitleOf(card: Json, doc: BoardDocument, config: GitFilesConfig): string {
  const id = textOf(getPath(card, config.mapping.cardColumn));
  if (!id) return '';
  const column = boardColumns(doc, config)?.find((c) => c.id === id);
  return column ? column.title : '';
}

function holds(condition: Condition, card: Json, group: string): boolean {
  const raw = condition.path === '$group' ? group : getPath(card, condition.path);
  const value = textOf(raw).slice(0, MATCH_INPUT_MAX);
  if (condition.present !== undefined) {
    const present =
      condition.path === '$group'
        ? value !== ''
        : raw !== undefined && raw !== null && value !== '';
    if (present !== condition.present) return false;
  }
  if (condition.equals !== undefined && value !== condition.equals) return false;
  if (condition.matches !== undefined && !new RegExp(condition.matches, 'iu').test(value))
    return false;
  if (condition.notMatches !== undefined && new RegExp(condition.notMatches, 'iu').test(value))
    return false;
  return true;
}

type Rules = Extract<DerivedField, { kind: 'rules' }>;

function ruleValue(rule: Rules, card: Json, group: string): string {
  for (const entry of rule.rules) {
    if (entry.when.every((c) => holds(c, card, group))) return entry.value;
  }
  return rule.default;
}

function derivedValue(
  rule: DerivedField,
  card: Json,
  doc: BoardDocument,
  config: GitFilesConfig,
): JsonValue | undefined {
  const group = groupTitleOf(card, doc, config);
  switch (rule.kind) {
    case 'rules':
      return ruleValue(rule, card, group);
    case 'list': {
      const out = [...rule.constants];
      for (const path of rule.paths) {
        const value = textOf(getPath(card, path));
        if (value && !out.includes(value)) out.push(value);
      }
      return out;
    }
    case 'text': {
      const parts: string[] = [];
      for (const section of rule.sections) {
        const value = getPath(card, section.path);
        if (value !== undefined && textOf(show(value)))
          parts.push(`## ${section.title}\n\n${show(value)}`);
      }
      if (rule.rest) {
        const lines = Object.entries(card)
          .filter(([key]) => !rule.rest!.exclude.includes(key))
          .map(([key, value]) => `- ${key}: ${show(value).replace(/\s*\n\s*/g, ' ')}`);
        if (rule.rest.groupLabel && group) lines.unshift(`- ${rule.rest.groupLabel}: ${group}`);
        if (lines.length > 0) parts.push(`## ${rule.rest.title}\n\n${lines.join('\n')}`);
      }
      return parts.join('\n\n');
    }
  }
}

/**
 * Where a derived `rules` field with `write` puts a card for `value`, judged by the column titles alone (`$group`
 * rules): the column the card stands in if it already gives the value, else the one it stood in last that does
 * (`earlier`, newest first), else the first one that does, else a new column (`create`) if the configuration names a title. `null`: there is no place for the value.
 */
export function columnForDerivedValue(
  doc: BoardDocument,
  config: GitFilesConfig,
  key: string,
  value: unknown,
  card: Json | null = null,
  earlier: string[] = [],
): { id: string; title: string } | { create: string } | null {
  const rule = config.mapping.derived[key];
  if (!rule || rule.kind !== 'rules' || !rule.write || typeof value !== 'string') return null;
  const groupOnly = rule.rules.filter((r) => r.when.every((c) => c.path === '$group'));
  const avoid = rule.write.notByDefault ? new RegExp(rule.write.notByDefault, 'iu') : null;
  const gives = (title: string): boolean => {
    const hit = groupOnly.find((r) => r.when.every((c) => holds(c, {}, title)));
    if (hit) return hit.value === value;
    return rule.default === value && !avoid?.test(title.slice(0, MATCH_INPUT_MAX));
  };
  const columns = boardColumns(doc, config) ?? [];
  const currentId = card ? textOf(getPath(card, config.mapping.cardColumn)) : '';
  const found =
    [currentId, ...earlier]
      .map((id) => columns.find((c) => c.id === id && gives(c.title)))
      .find((c) => c !== undefined) ?? columns.find((c) => gives(c.title));
  if (found) return found;
  const title = rule.write.create?.[value];
  return title !== undefined && columns.length < 100 && gives(title) ? { create: title } : null;
}

/** Adds a column at the end of the board and returns its id (derived from the title, unique on the board). */
export function appendColumn(doc: BoardDocument, config: GitFilesConfig, title: string): string {
  const list = getPath(doc.root, config.mapping.columns);
  if (!Array.isArray(list))
    throw new SyncError('invalid_config', 'The column list is missing in the board file.');
  const taken = new Set((boardColumns(doc, config) ?? []).map((c) => c.id));
  const base =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'column';
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  const column: Json = {};
  setPath(column, config.mapping.columnId, id);
  setPath(column, config.mapping.columnTitle, title);
  list.push(column);
  return id;
}

/** External fields of a card by the configured paths; fields the card does not have are left out. */
export function cardFields(card: Json, config: GitFilesConfig, doc?: BoardDocument): Fields {
  const fields: Record<string, JsonValue> = {};
  if (doc) {
    for (const [key, rule] of Object.entries(config.mapping.derived)) {
      const value = derivedValue(rule, card, doc, config);
      if (value !== undefined)
        fields[key] = typeof value === 'string' ? value.slice(0, 60_000) : value;
    }
  }
  for (const [key, path] of Object.entries(config.mapping.fields)) {
    const value = getPath(card, path);
    if (value === undefined) continue;
    const text = JSON.stringify(value);
    if (text === undefined) continue;
    if (Buffer.byteLength(text) > FIELD_LIMIT)
      throw new SyncError('invalid_config', 'A card field in the board file is too large.');
    fields[key] = value as JsonValue;
  }
  return fields;
}

export function boardName(doc: BoardDocument, config: GitFilesConfig, filePath: string): string {
  const named = getPath(doc.root, config.mapping.boardName);
  if (typeof named === 'string' && named.trim()) return named.trim().slice(0, 500);
  const base = filePath.split('/').at(-1) ?? filePath;
  return base.replace(/\.[^.]+$/, '').slice(0, 500) || filePath.slice(0, 500);
}

export function boardColumns(
  doc: BoardDocument,
  config: GitFilesConfig,
): { id: string; title: string }[] | undefined {
  const list = getPath(doc.root, config.mapping.columns);
  if (!Array.isArray(list)) return undefined;
  const out: { id: string; title: string }[] = [];
  for (const entry of list) {
    const id = getPath(entry, config.mapping.columnId);
    const title = getPath(entry, config.mapping.columnTitle);
    const idText = typeof id === 'string' || typeof id === 'number' ? String(id) : '';
    if (!idText) continue;
    out.push({
      id: idText.slice(0, 512),
      title: (typeof title === 'string' ? title : idText).slice(0, 500),
    });
    if (out.length >= 100) break;
  }
  return out;
}

/** Sets one field of one card in place; returns false if the value is already there. */
export function patchCardField(card: Json, path: string, value: unknown): boolean {
  if (JSON.stringify(getPath(card, path)) === JSON.stringify(value)) return false;
  setPath(card, path, value);
  return true;
}

export function findCard(
  doc: BoardDocument,
  config: GitFilesConfig,
  externalId: string,
): Json | null {
  return cardList(doc, config).find((card) => cardIdOf(card, config) === externalId) ?? null;
}

/** Takes one card (as returned by `findCard`) out of the card list. */
export function removeCard(doc: BoardDocument, config: GitFilesConfig, card: Json): void {
  const list = rawCardList(doc, config);
  const at = list.indexOf(card);
  if (at >= 0) list.splice(at, 1);
}

/** Appends a card (new id, given fields); the list must exist. */
export function appendCard(doc: BoardDocument, config: GitFilesConfig, card: Json): void {
  rawCardList(doc, config).push(card);
}
