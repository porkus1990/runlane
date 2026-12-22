const base = 'https://www.googleapis.com/calendar/v3';

export class CalendarError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

type Write = { method: 'POST' | 'PATCH' | 'DELETE'; body?: unknown; revision?: string };

export interface CalendarClient {
  request<T>(path: string, write?: Write): Promise<T>;
}

export function createCalendarClient(
  token: string,
  renew?: string,
  fetcher: typeof fetch = fetch,
): CalendarClient {
  async function renewToken() {
    if (!renew) return false;
    const { urls, ticket } = JSON.parse(Buffer.from(renew, 'base64url').toString('utf8')) as {
      urls: string[];
      ticket: string;
    };
    for (const url of urls) {
      const response = await fetcher(url, {
        method: 'POST',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket }),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null);
      if (!response) continue;
      if (!response.ok) return false;
      const fresh = (await response.json().catch(() => null)) as { access_token?: string } | null;
      if (!fresh?.access_token) return false;
      token = fresh.access_token;
      return true;
    }
    return false;
  }

  return {
    async request<T>(path: string, write?: Write): Promise<T> {
      const send = () =>
        fetcher(`${base}${path}`, {
          method: write?.method ?? 'GET',
          redirect: 'error',
          headers: {
            Authorization: `Bearer ${token}`,
            ...(write?.body === undefined ? {} : { 'Content-Type': 'application/json' }),
            ...(write?.revision ? { 'If-Match': write.revision } : {}),
          },
          ...(write?.body === undefined ? {} : { body: JSON.stringify(write.body) }),
          signal: AbortSignal.timeout(30_000),
        }).catch(() => null);
      let response = await send();
      if (response?.status === 401 && !write && (await renewToken())) response = await send();
      switch (response?.status) {
        case 401:
          throw new CalendarError('calendar.authentication', 'Erneut verbinden. / Reconnect.');
        case 403:
          throw new CalendarError(
            'calendar.forbidden',
            'Kalenderrecht fehlt. / Calendar access denied.',
          );
        case 404:
        case 410:
          throw new CalendarError(
            'calendar.not_found',
            'Kalender oder Termin nicht gefunden. / Calendar or event not found.',
          );
        case 409:
        case 412:
          throw new CalendarError(
            'calendar.stale',
            'Neue Vorschau erforderlich. / Refresh the preview.',
          );
        case 429:
          throw new CalendarError(
            'calendar.rate_limit',
            `Anbieterlimit erreicht. / Provider rate limit. Retry-After: ${response.headers.get('Retry-After') ?? '—'}`,
          );
      }
      if (response?.status === 204 && write?.method === 'DELETE') return undefined as T;
      if (response?.ok) {
        const data = (await response.json().catch(() => null)) as T | null;
        if (data !== null && typeof data === 'object' && !Array.isArray(data)) return data;
      }
      if (write && (!response || response.status >= 500 || response.ok)) {
        throw new CalendarError(
          'calendar.unknown_result',
          'Schreibergebnis unklar. / Write result unknown.',
        );
      }
      throw new CalendarError(
        'calendar.failed',
        `Kalenderanfrage fehlgeschlagen. / Calendar request failed (${response?.status ?? 'offline'}).`,
      );
    },
  };
}
