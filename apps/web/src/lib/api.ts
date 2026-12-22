/** JSON client for the REST API. */
import type { TFunction } from 'i18next';
import { apiErrorSchema } from '@werkbank/shared/api';

export class ApiRequestError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string) {
    const safeCode = /^[a-z][a-z0-9_-]{0,48}\.[a-z][a-z0-9_-]{0,48}$/.test(code)
      ? code
      : 'common.unknown';
    super(safeCode);
    this.status = status;
    this.code = safeCode;
  }
}

export async function api<T>(
  path: string,
  { method = 'GET', body, signal }: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      signal,
      ...(body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    signal?.throwIfAborted();
    throw new ApiRequestError(0, 'common.network');
  }
  if (response.status === 204) return undefined as T;
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsed = apiErrorSchema.safeParse(data);
    throw new ApiRequestError(
      response.status,
      parsed.success ? parsed.data.error.code : 'common.unknown',
    );
  }
  return data as T;
}

/** Localized text for an error: the code `<area>.<name>` is the key `<area>:errors.<name>`. */
export function errorText(t: TFunction, error: unknown): string {
  if (!(error instanceof ApiRequestError)) return t('common:errors.unknown');
  const [area = 'common', name = 'unknown'] = error.code.split('.');
  return t(`${area}:errors.${name}`, {
    defaultValue: t('interface:errorWithCode', { code: error.code }),
  });
}
