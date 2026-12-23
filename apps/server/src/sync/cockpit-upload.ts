/**
 * Boards of the Personal Cockpit from uploaded files (the former Cockpit import, SY-8). There is no mapping logic of
 * its own: the files are read with the same preset (`personal-cockpit` of the `git-files` connector) and the same
 * stored mapping as a synchronised source, so an upload and a source give the same cards.
 */
import type { CardPriority } from '@runlane/shared';
import { syncMappingSchema } from '@runlane/shared';
import { applyPreset, gitFilesConfigSchema } from './connectors/git-files/config.ts';
import { cardFields, getPath, type BoardDocument } from './connectors/git-files/document.ts';
import { PERSONAL_COCKPIT_MAPPING } from './connectors/git-files/presets.ts';
import { mapFields } from './engine/mapping.ts';

export interface BoardFile {
  /** File name, e.g. `radlapp.json`. */
  name: string;
  content: string;
}

export type ImportRole = 'backlog' | 'todo' | 'waiting' | 'done';

export interface ImportCard {
  /** `<board>/<card id>`; recognises the card when it is imported again. */
  key: string;
  title: string;
  body: string;
  role: ImportRole;
  kind: 'code' | 'action';
  priority: CardPriority;
  labels: string[];
  fields: Record<string, string>;
}

export interface ImportBoard {
  /** Name of the board file, made safe for a project slug. */
  slug: string;
  name: string;
  description: string;
  cards: ImportCard[];
}

export interface ParsedBoards {
  boards: ImportBoard[];
  /** Files that are no board (e.g. `overview.json`) or cannot be read. */
  ignored: { name: string; reason: 'no_board' | 'invalid_json' | 'duplicate' }[];
}

type Json = Record<string, unknown>;

const config = gitFilesConfigSchema.parse(
  applyPreset({
    repository: { provider: 'github', owner: 'example', name: 'boards' },
    preset: 'personal-cockpit',
  }),
);
const mapping = syncMappingSchema.parse(PERSONAL_COCKPIT_MAPPING);

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');
const show = (value: unknown): string =>
  typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
const cut = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

export function toSlug(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/\.json$/, '')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const slug = /^[a-z]/.test(base) ? base : `p-${base}`;
  return slug.slice(0, 40).replace(/-+$/, '');
}

const ROLES = new Set<string>(['backlog', 'todo', 'waiting', 'done']);

function cardOf(slug: string, card: Json, doc: BoardDocument): ImportCard | null {
  const fields = cardFields(card, config, doc);
  const mapped = mapFields(fields, mapping).values;
  const title = text(card['title']);
  const id = text(typeof card['id'] === 'number' ? String(card['id']) : card['id']) || title;
  if (!title) return null;
  const status = mapped.get('status');
  const kind = mapped.get('type');
  const priority = mapped.get('priority');
  const custom = (key: string) => {
    const value = mapped.get(`custom:${key}`);
    return value === undefined ? undefined : show(value);
  };
  const kept: Record<string, string> = {};
  for (const key of ['evidence', 'source', 'wer']) {
    const value = custom(key);
    if (value !== undefined) kept[key] = value;
  }
  return {
    key: `${slug}/${id}`,
    title: cut(title, 300),
    body: typeof mapped.get('text') === 'string' ? (mapped.get('text') as string) : '',
    role: typeof status === 'string' && ROLES.has(status) ? (status as ImportRole) : 'todo',
    kind: kind === 'action' ? 'action' : 'code',
    priority: priority === 'hoch' || priority === 'niedrig' ? priority : 'mittel',
    labels: Array.isArray(mapped.get('labels')) ? (mapped.get('labels') as string[]) : [],
    fields: kept,
  };
}

export function parseBoards(files: BoardFile[]): ParsedBoards {
  const result: ParsedBoards = { boards: [], ignored: [] };
  for (const { name, content } of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    let root: unknown;
    try {
      root = JSON.parse(content);
    } catch {
      result.ignored.push({ name, reason: 'invalid_json' });
      continue;
    }
    const list = isObject(root) ? getPath(root, config.mapping.cards) : undefined;
    if (!isObject(root) || !Array.isArray(list) || !text(root['title'])) {
      result.ignored.push({ name, reason: 'no_board' });
      continue;
    }
    const slug = toSlug(name);
    if (result.boards.some((other) => other.slug === slug)) {
      result.ignored.push({ name, reason: 'duplicate' });
      continue;
    }
    const doc: BoardDocument = { root, indent: 2, eol: '\n', trailingNewline: true };
    const cards = new Map<string, ImportCard>();
    for (const raw of list.filter(isObject)) {
      const card = cardOf(slug, raw, doc);
      if (card && !cards.has(card.key)) cards.set(card.key, card);
    }
    result.boards.push({
      slug,
      name: cut(text(root['title']), 100),
      description: text(root['summary']),
      cards: [...cards.values()],
    });
  }
  return result;
}
