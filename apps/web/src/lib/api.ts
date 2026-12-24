/** JSON client for the REST API. */
import { isPractice } from './practice.ts';
import type { TFunction } from 'i18next';

export class ApiRequestError extends Error {
  status: number;
  code: string;
  /** Extra data of the refusal, e.g. the current card after a conflict. */
  details: unknown;

  constructor(status: number, code: string, details?: unknown) {
    const safeCode = /^[a-z][a-z0-9_-]{0,48}\.[a-z][a-z0-9_-]{0,48}$/.test(code)
      ? code
      : 'common.unknown';
    super(safeCode);
    this.status = status;
    this.code = safeCode;
    this.details = details;
  }
}

export async function api<T>(
  path: string,
  { method = 'GET', body, signal }: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<T> {
  if (isPractice) {
    const { request } = await import('../demo/workspace.ts');
    signal?.throwIfAborted();
    const result = request(path, method, body);
    if (result === undefined) throw new ApiRequestError(422, 'common.validation');
    return structuredClone(result) as T;
  }
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      signal,
      ...(body === undefined
        ? {}
        : body instanceof Blob
          ? // A file goes as it is (attachments of a card).
            { headers: { 'Content-Type': 'application/octet-stream' }, body }
          : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
  } catch {
    signal?.throwIfAborted();
    throw new ApiRequestError(0, 'common.network');
  }
  if (response.status === 204) return undefined as T;
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    // Load validation only for error bodies. A missing chunk (e.g. after a
    // deployment) must not hide a 401 or turn it into a successful request.
    const parsed = await import('@runlane/shared/api')
      .then(({ apiErrorSchema }) => apiErrorSchema.safeParse(data))
      .catch(() => undefined);
    throw new ApiRequestError(
      response.status,
      parsed?.success ? parsed.data.error.code : 'common.unknown',
      parsed?.success ? parsed.data.error.details : undefined,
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
