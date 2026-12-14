/** HTTP for the self-hosted providers. Redirects are never followed: they could lead elsewhere. */
import { timingSafeEqual } from 'node:crypto';
import { ProviderError } from './types.ts';

export interface HttpOptions {
  /** Name used in error messages. */
  label: string;
  /** Checked base address plus API prefix. */
  api: string;
  headers: Record<string, string>;
  fetcher: typeof fetch;
}

const MAX_PAGES = 20;

export function createHttp({ label, api, headers, fetcher }: HttpOptions) {
  async function send(method: string, path: string, body?: unknown): Promise<Response> {
    let response: Response;
    try {
      response = await fetcher(`${api}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          'User-Agent': 'werkbank',
          ...headers,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'manual',
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      // The error text of the HTTP client is not passed on.
      throw new ProviderError('network', `${label} ist nicht erreichbar.`);
    }
    if (response.ok) return response;
    const { status } = response;
    if (response.type === 'opaqueredirect' || (status >= 300 && status < 400)) {
      throw new ProviderError(
        'rejected',
        `${label} leitet um. Stimmt die Server-Adresse der Verbindung?`,
        status,
      );
    }
    if (status === 429) {
      throw new ProviderError('rate_limited', `${label}-Limit erreicht.`, status);
    }
    const code =
      status === 401
        ? 'unauthorized'
        : status === 403
          ? 'forbidden'
          : status === 404
            ? 'not_found'
            : 'rejected';
    throw new ProviderError(
      code,
      `${label} antwortet mit ${status}: ${await errorText(response)}`,
      status,
    );
  }

  async function errorText(response: Response): Promise<string> {
    try {
      const data = (await response.json()) as { message?: unknown; error?: unknown };
      const message = data.message ?? data.error ?? 'ohne Meldung';
      return (typeof message === 'string' ? message : JSON.stringify(message)).slice(0, 500);
    } catch {
      return 'ohne Meldung';
    }
  }

  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> =>
    (await send(method, path, body)).json() as Promise<T>;

  /**
   * All pages of a list. The `Link` header only says that there is more: its address is never
   * requested, the next page number is appended to our own address.
   */
  async function pages<T>(path: string, size: string): Promise<T[]> {
    const items: T[] = [];
    const separator = path.includes('?') ? '&' : '?';
    for (let page = 1; page <= MAX_PAGES; page++) {
      const response = await send('GET', `${path}${separator}${size}&page=${page}`);
      items.push(...((await response.json()) as T[]));
      if (!/rel="next"/.test(response.headers.get('link') ?? '')) break;
    }
    return items;
  }

  /** `null` if it does not exist. */
  async function find<T>(path: string): Promise<T | null> {
    try {
      return await call<T>('GET', path);
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'not_found') return null;
      throw error;
    }
  }

  return { send, call, pages, find };
}

export function webhookHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const NAME = /^[A-Za-z0-9_.-]+$/;

/** One path component from stored data; rejects traversal. */
export function segment(value: string): string {
  if (!NAME.test(value) || value === '.' || value === '..') {
    throw new ProviderError('rejected', 'Ungültiger Repository-Name.');
  }
  return value;
}

/** Path inside a repository, or `null` if it tries to leave it. */
export function filePath(path: string): string[] | null {
  const parts = path.split('/').filter(Boolean);
  return parts.some((p) => p === '.' || p === '..') ? null : parts;
}
