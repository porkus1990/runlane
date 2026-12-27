/**
 * Writes a changed JSON document back in the layout of its source text: whatever did not change keeps its exact
 * characters (compact lines, blank lines, escapes), so a commit shows only the real change.
 *
 * `readLayout` remembers where every object and array of the parsed document came from (by identity, before anything
 * is changed); `writeLayout` walks the changed document and copies or replaces the pieces.
 */
import { isDeepStrictEqual } from 'node:util';

interface Node {
  start: number;
  end: number;
  /** Children in the order of the text; `key` is the raw text up to the value (`"name": `), empty in arrays. */
  children: { name: string; key: string; node: Node }[] | null;
  kind: 'object' | 'array' | 'value';
}

export interface Layout {
  text: string;
  eol: string;
  indent: string;
  root: Node;
  nodes: WeakMap<object, Node>;
}

const SPACE = /[ \t\r\n]*/y;

/** The layout of a valid JSON text whose parsed value is `value`; `null` if it cannot be told for sure. */
export function readLayout(
  text: string,
  value: unknown,
  style: { eol: string; indent: string | number },
): Layout | null {
  let at = 0;
  const nodes = new WeakMap<object, Node>();
  const skip = () => {
    SPACE.lastIndex = at;
    SPACE.exec(text);
    at = SPACE.lastIndex;
  };
  const string = () => {
    at += 1;
    while (text[at] !== '"') at += text[at] === '\\' ? 2 : 1;
    at += 1;
  };
  const read = (current: unknown): Node => {
    const start = at;
    const open = text[at];
    if (open !== '{' && open !== '[') {
      if (open === '"') string();
      else while (at < text.length && !/[\s,\]}]/.test(text[at]!)) at += 1;
      return { start, end: at, children: null, kind: 'value' };
    }
    const kind = open === '{' ? 'object' : 'array';
    if (typeof current !== 'object' || current === null) throw new Error('layout mismatch');
    const children: NonNullable<Node['children']> = [];
    const seen = new Set<string>();
    at += 1;
    skip();
    while (text[at] !== (kind === 'object' ? '}' : ']')) {
      let name = String(children.length);
      const from = at;
      if (kind === 'object') {
        string();
        name = JSON.parse(text.slice(from, at)) as string;
        // A repeated key has no single place in the text.
        if (seen.has(name)) throw new Error('repeated key');
        seen.add(name);
        skip();
        at += 1;
        skip();
      }
      const key = text.slice(from, at);
      children.push({ name, key, node: read((current as Record<string, unknown>)[name]) });
      skip();
      if (text[at] === ',') {
        at += 1;
        skip();
      }
    }
    at += 1;
    const node: Node = { start, end: at, children, kind };
    nodes.set(current, node);
    return node;
  };
  try {
    skip();
    const root = read(value);
    const indent = typeof style.indent === 'number' ? ' '.repeat(style.indent) : style.indent;
    return { text, eol: style.eol, indent, root, nodes };
  } catch {
    return null;
  }
}

/** `{"a": 1, "b": [2, 3]}`: one line with a space after commas and colons. */
function oneLine(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(oneLine).join(', ')}]`;
  if (typeof value === 'object' && value !== null) {
    const parts = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${JSON.stringify(k)}: ${oneLine(v)}`);
    return `{${parts.join(', ')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** The text of the changed document, or `null` if it would not read back as exactly this document. */
export function writeLayout(layout: Layout, root: unknown): string | null {
  const { text, nodes, eol, indent } = layout;
  const fresh = (value: unknown, depth: number, inline: boolean): string =>
    inline
      ? oneLine(value)
      : (JSON.stringify(value, null, indent) ?? 'null').replace(/\n/g, eol + indent.repeat(depth));

  const write = (value: unknown, old: Node | undefined, depth: number, inline: boolean): string => {
    if (typeof value !== 'object' || value === null) {
      const same =
        old?.kind === 'value' && Object.is(JSON.parse(text.slice(old.start, old.end)), value);
      return same ? text.slice(old.start, old.end) : fresh(value, depth, inline);
    }
    const kind = Array.isArray(value) ? 'array' : 'object';
    const node = nodes.get(value) ?? (old?.kind === kind ? old : undefined);
    if (!node?.children || node.children.length === 0) {
      const empty = Object.keys(value).length === 0;
      return node && empty ? text.slice(node.start, node.end) : fresh(value, depth, inline);
    }
    const children = node.children;
    // Where every entry of the new value stood before (`-1` = new).
    const entries: { key: string; value: unknown; from: number }[] = [];
    if (kind === 'array') {
      const items = value as unknown[];
      const byNode = new Map(children.map((c, i) => [c.node, i]));
      for (const [i, item] of items.entries()) {
        const known = typeof item === 'object' && item !== null ? nodes.get(item) : undefined;
        const at = known ? (byNode.get(known) ?? -1) : -1;
        const plain =
          children[i]?.node.kind === 'value' && (typeof item !== 'object' || item === null);
        entries.push({ key: '', value: item, from: at >= 0 ? at : plain ? i : -1 });
      }
    } else {
      const record = value as Record<string, unknown>;
      const names = new Set(children.map((c) => c.name));
      for (const [i, c] of children.entries())
        if (Object.hasOwn(record, c.name) && record[c.name] !== undefined)
          entries.push({ key: c.key, value: record[c.name], from: i });
      const spaced = /:\s/.test(children[0]!.key) ? ': ' : ':';
      for (const [name, v] of Object.entries(record))
        if (!names.has(name) && v !== undefined)
          entries.push({ key: JSON.stringify(name) + spaced, value: v, from: -1 });
    }
    const close = text[node.end - 1]!;
    if (entries.length === 0) return text[node.start]! + close;
    const begin = (i: number) => children[i]!.node.start - children[i]!.key.length;
    const lead = text.slice(node.start + 1, begin(0));
    const tail = text.slice(children.at(-1)!.node.end, node.end - 1);
    const gap = (i: number) => text.slice(children[i]!.node.end, begin(i + 1));
    const usual = children.length > 1 ? gap(0) : `,${lead === '' ? ' ' : lead}`;
    const childInline =
      kind === 'array'
        ? !text.slice(begin(0), children[0]!.node.end).includes('\n')
        : !lead.includes('\n');
    let out = text[node.start]! + lead;
    for (const [i, entry] of entries.entries()) {
      if (i > 0) {
        const before = entries[i - 1]!.from;
        out += before >= 0 && entry.from === before + 1 ? gap(before) : usual;
      }
      const from = entry.from >= 0 ? children[entry.from]!.node : undefined;
      out +=
        entry.key + write(entry.value, from, depth + (lead.includes('\n') ? 1 : 0), childInline);
    }
    return out + tail + close;
  };

  try {
    const start = text.slice(0, layout.root.start);
    const result = start + write(root, layout.root, 0, false) + text.slice(layout.root.end);
    // The last word: the text must read back as exactly this document.
    return isDeepStrictEqual(JSON.parse(result), JSON.parse(JSON.stringify(root))) ? result : null;
  } catch {
    return null;
  }
}
