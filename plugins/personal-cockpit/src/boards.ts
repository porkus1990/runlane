/**
 * REFERENCE ONLY (SY-8). The server no longer imports this file: uploads and synchronised sources use the preset and
 * the mapping profile "personal-cockpit" of the `git-files` connector. It stays as the reference of the former import
 * for `apps/server/src/sync/cockpit-upload.test.ts` (same cards as before). The plugin keeps its agent tools only.
 *
 * Reads boards of the Personal Cockpit (`board/projects/<slug>.json`, format in `board/README.md`
 * of that repository) and maps them to Runlane projects and cards (PLAN 17). Pure logic without
 * runtime imports: the server imports this file directly, also in the production image.
 */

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
  priority: 'hoch' | 'mittel' | 'niedrig';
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

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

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

// Cockpit exports use a person's first name, optionally followed by "kurz".
function isPersonalAssignment(value: string): boolean {
  return (
    /^[\p{L}][\p{L}'-]*(?:\s+kurz)?$/iu.test(value) &&
    !/^(?:claude|codex|chatgpt|gemini|agent|auto|niemand|offen|unassigned)\b/i.test(value)
  );
}

/**
 * Where a card goes. None of these columns starts runs. Order matters: finished cards stay
 * finished, personal assignments wait for input.
 */
export function roleOf(card: Json, groupTitle: string): ImportRole {
  if (/^erledigt/i.test(groupTitle)) return 'done';
  if (isPersonalAssignment(text(card['wer']))) return 'waiting';
  if (/entscheidung|wartet auf dich/i.test(groupTitle)) return 'waiting';
  return text(card['wann']) ? 'backlog' : 'todo';
}

/** Fields with a fixed place on the Runlane card. */
const PLACED = new Set(['id', 'column', 'title', 'priority', 'evidence', 'source']);

const show = (value: unknown): string =>
  typeof value === 'string' ? value : JSON.stringify(value);

function bodyOf(card: Json, groupTitle: string): string {
  const parts: string[] = [];
  const section = (title: string, value: unknown) => {
    if (value !== undefined && text(show(value))) parts.push(`## ${title}\n\n${show(value)}`);
  };
  section('Woran erkannt', card['evidence']);
  section('Quelle', card['source']);
  const rest = Object.entries(card)
    .filter(([key]) => !PLACED.has(key))
    .map(([key, value]) => `- ${key}: ${show(value).replace(/\s*\n\s*/g, ' ')}`);
  if (groupTitle) rest.unshift(`- Gruppe im Cockpit: ${groupTitle}`);
  if (rest.length > 0) parts.push(`## Aus dem Cockpit\n\n${rest.join('\n')}`);
  return parts.join('\n\n');
}

function cardOf(slug: string, card: Json, groups: Map<string, string>): ImportCard | null {
  const title = text(card['title']);
  const id = text(typeof card['id'] === 'number' ? String(card['id']) : card['id']) || title;
  if (!title) return null;
  const groupTitle = groups.get(text(card['column'])) ?? '';
  const priority = text(card['priority']);
  const wer = text(card['wer']);
  const fields: Record<string, string> = {};
  for (const key of ['evidence', 'source', 'wer']) {
    if (card[key] !== undefined) fields[key] = show(card[key]);
  }
  return {
    key: `${slug}/${id}`,
    title: cut(title, 300),
    body: bodyOf(card, groupTitle),
    role: roleOf(card, groupTitle),
    kind: isPersonalAssignment(wer) ? 'action' : 'code',
    priority: priority === 'hoch' || priority === 'niedrig' ? priority : 'mittel',
    labels: [...new Set(['cockpit', text(card['type']), text(card['check'])].filter(Boolean))],
    fields,
  };
}

export function parseBoards(files: BoardFile[]): ParsedBoards {
  const result: ParsedBoards = { boards: [], ignored: [] };
  for (const { name, content } of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    let board: unknown;
    try {
      board = JSON.parse(content);
    } catch {
      result.ignored.push({ name, reason: 'invalid_json' });
      continue;
    }
    if (!isObject(board) || !Array.isArray(board['cards']) || !text(board['title'])) {
      result.ignored.push({ name, reason: 'no_board' });
      continue;
    }
    const slug = toSlug(name);
    if (result.boards.some((other) => other.slug === slug)) {
      result.ignored.push({ name, reason: 'duplicate' });
      continue;
    }
    const groups = new Map(
      (Array.isArray(board['columns']) ? board['columns'] : [])
        .filter(isObject)
        .map((column) => [text(column['id']), text(column['title'])]),
    );
    const cards = new Map<string, ImportCard>();
    for (const raw of board['cards'].filter(isObject)) {
      const card = cardOf(slug, raw, groups);
      if (card && !cards.has(card.key)) cards.set(card.key, card);
    }
    result.boards.push({
      slug,
      name: cut(text(board['title']), 100),
      description: text(board['summary']),
      cards: [...cards.values()],
    });
  }
  return result;
}
