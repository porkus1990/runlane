/**
 * Short-lived access tokens (e.g. Google) do not travel in the MCP config, which the agent can read.
 * The config only holds a marker with a one-time ticket; the gateway redeems it at the Werkbank
 * server when it starts the plugin, so the ticket in the file is already spent.
 */
const PREFIX = 'werkbank-token:';
const MARKER = /werkbank-token:([A-Za-z0-9_-]+)/g;

interface Ticket {
  /** Addresses of the server, tried in order. */
  urls: string[];
  ticket: string;
}

const encode = (ticket: Ticket) => Buffer.from(JSON.stringify(ticket)).toString('base64url');

export const tokenMarker = (urls: string[], ticket: string): string =>
  PREFIX + encode({ urls, ticket });

interface Redeemed {
  access_token: string;
  /** Lets the plugin fetch a new token while its run is active. */
  renew: string;
}

async function redeem({ urls, ticket }: Ticket, fetcher: typeof fetch): Promise<Redeemed> {
  let failure = 'Server nicht erreichbar.';
  for (const url of urls) {
    let response: Response;
    try {
      response = await fetcher(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      continue;
    }
    if (response.ok) return (await response.json()) as Redeemed;
    failure = `HTTP ${response.status}`;
    break;
  }
  throw new Error(`Zugriffstoken nicht erhalten: ${failure}`);
}

/**
 * Replaces the markers in the values. With `renew`, a value named `X` that held a marker gets a
 * second entry `X_RENEW` (base64url JSON `{ urls, ticket }`) for the plugin.
 */
export async function resolveTokens(
  values: Record<string, string>,
  { renew }: { renew: boolean },
  fetcher: typeof fetch = fetch,
): Promise<Record<string, string>> {
  const resolved: Record<string, string> = {};
  for (const [name, value] of Object.entries(values)) {
    let result = value;
    for (const [marker, data = ''] of value.matchAll(MARKER)) {
      const ticket = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as Ticket;
      const token = await redeem(ticket, fetcher);
      result = result.replace(marker, () => token.access_token);
      if (renew) resolved[`${name}_RENEW`] = encode({ urls: ticket.urls, ticket: token.renew });
    }
    resolved[name] = result;
  }
  return resolved;
}
