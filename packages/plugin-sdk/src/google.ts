/**
 * Calls to a Google REST API with the access token a plugin of a run gets. The token handover is
 * described in `packages/mcp-gateway/src/token.ts`.
 */
export interface GoogleClient {
  /** `path` below the base address; a body makes it a POST. */
  request<T>(path: string, body?: unknown): Promise<T>;
}

/** Asks the Werkbank for a new access token. */
async function renewToken(renew: string, fetcher: typeof fetch): Promise<string | null> {
  const { urls, ticket } = JSON.parse(Buffer.from(renew, 'base64url').toString('utf8')) as {
    urls: string[];
    ticket: string;
  };
  for (const url of urls) {
    try {
      const response = await fetcher(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket }),
      });
      if (!response.ok) return null;
      return ((await response.json()) as { access_token: string }).access_token;
    } catch {
      // try the next address
    }
  }
  return null;
}

export interface GoogleClientOptions {
  /** Name of the service in error messages, e.g. `Gmail`. */
  service: string;
  base: string;
  token: string;
  renew?: string | undefined;
  fetcher?: typeof fetch | undefined;
}

export function createGoogleClient({
  service,
  base,
  token,
  renew,
  fetcher = fetch,
}: GoogleClientOptions): GoogleClient {
  let current = token;
  return {
    async request<T>(path: string, body?: unknown): Promise<T> {
      const send = () =>
        fetcher(`${base}${path}`, {
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            Authorization: `Bearer ${current}`,
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(30_000),
        });
      let response = await send();
      // Access tokens live about an hour; a rejected call was not executed, so it can be repeated.
      if (response.status === 401 && renew) {
        const fresh = await renewToken(renew, fetcher);
        if (fresh) {
          current = fresh;
          response = await send();
        }
      }
      const data = (await response.json().catch(() => null)) as
        (T & { error?: { message?: string } }) | null;
      if (!response.ok || !data) {
        const message = data?.error?.message ?? 'unbekannter Fehler';
        throw new Error(`${service} meldet HTTP ${response.status}: ${message}`);
      }
      return data;
    },
  };
}
