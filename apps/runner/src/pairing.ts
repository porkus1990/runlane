import { setTimeout as delay } from 'node:timers/promises';
import { RUNNER_PROTOCOL_VERSION, RUNNER_VERSION } from '@werkbank/runner-core/version';

export interface PendingCredential {
  server: string;
  token: string;
  device_secret: string;
  pairing_expires_at: string;
}

export interface Credential {
  server: string;
  token: string;
  expires_at: string;
}

const PREFIX = '/api/runners/pairing';

export function secureOrigin(value: string): string {
  const url = URL.canParse(value) && new URL(value);
  if (
    !url ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  )
    throw new Error('Die Serveradresse muss eine HTTPS-Adresse oder localhost sein.');
  return url.origin;
}

async function request(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
) {
  const timeout = AbortSignal.timeout(8_000);
  return fetcher(url, {
    ...init,
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
}

function call(
  fetcher: typeof fetch,
  server: string,
  action: string,
  data: Record<string, unknown>,
  signal?: AbortSignal,
) {
  return request(
    fetcher,
    secureOrigin(server) + PREFIX + '/' + action,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    },
    signal,
  );
}

export async function removeCredential(
  credential: Pick<Credential, 'server' | 'token'>,
  fetcher = fetch,
) {
  const response = await request(
    fetcher,
    secureOrigin(credential.server) + '/api/runners/session',
    {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${credential.token}` },
    },
  );
  if (![204, 401].includes(response.status))
    throw new Error('Server hat den Widerruf nicht bestätigt. Bitte erneut versuchen.');
}

export async function cancelPending(pending: PendingCredential, fetcher = fetch) {
  if (Date.parse(pending.pairing_expires_at) > Date.now()) {
    await call(fetcher, pending.server, 'cancel', { device_secret: pending.device_secret }).catch(
      () => null,
    );
  }
  await removeCredential(pending, fetcher);
}

export async function pairRunner(options: {
  server: string;
  name: string;
  log: (line: string) => void;
  savePending: (pending: PendingCredential) => void;
  clearPending: () => void;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
  pollInterval?: number;
}): Promise<Credential> {
  const { server, name, log, savePending, clearPending, signal, fetcher = fetch } = options;
  const start = await call(
    fetcher,
    server,
    'start',
    { name, version: RUNNER_VERSION, protocol_version: RUNNER_PROTOCOL_VERSION },
    signal,
  );
  if (start.status === 404)
    throw new Error('Gerätekopplung ist auf dem Server nicht verfügbar. Verwende --manual-token.');
  if (start.status === 409)
    throw new Error('Versionskonflikt. Lade das passende Runner-Paket vom Server.');
  if (start.status !== 201)
    throw new Error('Kopplung derzeit nicht verfügbar. Bitte später erneut versuchen.');
  const { code, device_secret, expires_at } = (await start.json()) as {
    code: string;
    device_secret: string;
    expires_at: string;
  };
  if (
    !/^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/.test(code) ||
    !/^wbd_[\w-]{43}$/.test(device_secret) ||
    !Number.isFinite(Date.parse(expires_at))
  ) {
    throw new Error('Ungültige Kopplungsantwort.');
  }
  const end = Math.min(Date.parse(expires_at), Date.now() + 5 * 60_000);
  let pending: PendingCredential | undefined;
  try {
    log(`Code: ${code}`);
    log(
      `Öffne ${secureOrigin(server)}, dann Einstellungen → Runner. Bestätige das Gerät für ein Projekt.`,
    );
    while (Date.now() < end) {
      await delay(options.pollInterval ?? 5_000, undefined, { signal });
      const poll = await call(fetcher, server, 'poll', { device_secret }, signal);
      if (poll.status === 202 || poll.status === 429) continue;
      if (poll.status !== 200) break;
      const { token } = (await poll.json()) as { token: string };
      if (!/^wbp_[\w-]{43}$/.test(token)) throw new Error('Ungültige Kopplungsantwort.');
      // The server activates the credential only after we have stored it.
      pending = { server, token, device_secret, pairing_expires_at: expires_at };
      savePending(pending);
      for (let attempt = 0; attempt < 3 && Date.now() < end; attempt++) {
        const confirm = await call(
          fetcher,
          server,
          'confirm',
          { device_secret, token },
          signal,
        ).catch(() => null);
        if (confirm?.ok) {
          const result = (await confirm.json()) as { expires_at: string };
          if (Date.parse(result.expires_at) > Date.now())
            return { server, token, expires_at: result.expires_at };
          throw new Error('Ungültige Kopplungsantwort.');
        }
        if (confirm?.status === 410) break;
        await delay(500, undefined, { signal });
      }
      break;
    }
    throw new Error(
      'Kopplung wurde abgelehnt, ist abgelaufen oder konnte nicht bestätigt werden. Starte die Kopplung erneut.',
    );
  } catch (error) {
    if (pending) {
      const revoked = await cancelPending(pending, fetcher).then(
        () => true,
        () => false,
      );
      if (revoked) clearPending();
    } else {
      await call(fetcher, server, 'cancel', { device_secret }).catch(() => null);
    }
    if (signal?.aborted) throw new Error('Kopplung abgebrochen.', { cause: error });
    throw error;
  }
}
