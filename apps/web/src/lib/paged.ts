/** Reads a cursor-paged list (`limit`, `cursor`, `next_cursor`) page by page, up to a bound. */
import { api } from './api.ts';

const PAGE_SIZE = 200;

export interface Paged<T> {
  items: T[];
  /** More entries exist on the server than were read. */
  truncated: boolean;
}

export async function fetchPagedList<K extends string, T>(
  path: string,
  key: K,
  maxPages = 5,
): Promise<Paged<T>> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const separator = path.includes('?') ? '&' : '?';
    const url: string =
      path +
      separator +
      'limit=' +
      PAGE_SIZE +
      (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
    const body: Record<K, T[]> & { next_cursor?: string | null } = await api(url);
    items.push(...body[key]);
    cursor = body.next_cursor ?? null;
    if (!cursor) break;
  }
  return { items, truncated: cursor !== null };
}

export async function fetchPages<K extends string, T>(
  path: string,
  key: K,
  maxPages = 5,
): Promise<T[]> {
  return (await fetchPagedList<K, T>(path, key, maxPages)).items;
}
