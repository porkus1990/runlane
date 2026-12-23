/**
 * The three ways a notification leaves the server.
 * Web Push: RFC 8030/8291/8292 via `web-push` (https://github.com/web-push-libs/web-push); the
 * library builds and encrypts the request, sending goes through our `fetch`.
 * ntfy: publish as JSON to the root URL (https://docs.ntfy.sh/publish/#publish-as-json).
 * E-mail: SMTP with nodemailer (https://nodemailer.com/smtp).
 */
import nodemailer from 'nodemailer';
import webpush from 'web-push';
import { BlockedTargetError, parseBaseUrl } from '@runlane/providers';
import type { AppContext } from '../context.ts';
import { isPushEndpoint, type Lookup } from './safe-url.ts';
import { readSecret, vapidKeys } from './secrets.ts';
import { readDevices, writeDevices, type Device, type NotifySettings } from './settings.ts';

export interface Message {
  title: string;
  body: string;
  /** Path in the web app that the notification opens. */
  path: string;
}

/** Fixed error codes of the delivery log (HA-4); never free text, so no address can leak. */
export const ERROR_CODES = [
  'network',
  'http_429',
  'http_5xx',
  'http_4xx',
  'blocked_target',
  'invalid_target',
  'not_configured',
  'smtp_temporary',
  'smtp_permanent',
  'target_gone',
  'internal',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Codes worth another attempt: the cause may pass by itself. */
const TRANSIENT = new Set<ErrorCode>(['network', 'http_429', 'http_5xx', 'smtp_temporary']);
export const isTransient = (code: ErrorCode) => TRANSIENT.has(code);

/**
 * A reason that may be shown and logged: it never holds addresses, topics or secrets. `code` is
 * the fixed class stored in the delivery log and decides whether a retry makes sense.
 */
export class SendError extends Error {
  readonly code: ErrorCode;
  constructor(message: string, code: ErrorCode = 'internal') {
    super(message);
    this.code = code;
  }
}

/** HTTP status of a rejecting service to a fixed code (429 and 5xx may pass, other 4xx not). */
export function statusCode(status: number): ErrorCode {
  if (status === 429) return 'http_429';
  return status >= 500 ? 'http_5xx' : 'http_4xx';
}

const TIMEOUT = 10_000;

export const smtpTarget = (email: NotifySettings['email']) => `${email.host}:${email.port}`;

export function ntfyUrl(url: string): string {
  try {
    return parseBaseUrl(url);
  } catch (error) {
    throw new SendError((error as Error).message, 'invalid_target');
  }
}

async function post(fetcher: typeof fetch, url: string, init: RequestInit): Promise<number> {
  try {
    // A redirect could lead anywhere, together with the authorization header.
    const response = await fetcher(url, {
      ...init,
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT),
    });
    await response.body?.cancel();
    return response.status;
  } catch (error) {
    // A refused target (private address, rebinding) never gets better by waiting.
    if (error instanceof BlockedTargetError) {
      throw new SendError('Das Ziel ist nicht zulässig.', 'blocked_target');
    }
    throw new SendError('Der Server ist nicht erreichbar.', 'network');
  }
}

export async function sendNtfy(
  ctx: AppContext,
  fetcher: typeof fetch,
  ntfy: NotifySettings['ntfy'],
  message: Message,
): Promise<void> {
  if (!ntfy.topic) throw new SendError('Das Thema fehlt.', 'not_configured');
  const url = ntfyUrl(ntfy.url);
  const token = readSecret(ctx, 'ntfy', url);
  const status = await post(fetcher, url, {
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      topic: ntfy.topic,
      title: message.title,
      message: message.body,
      click: `${ctx.config.publicUrl}${message.path}`,
    }),
  });
  if (status >= 300) throw new SendError(`ntfy meldet HTTP ${status}.`, statusCode(status));
}

/** Subject of the VAPID token: a contact of this installation (some services reject localhost). */
function vapidSubject(ctx: AppContext): string {
  const url = new URL(ctx.config.publicUrl);
  if (url.protocol === 'https:' && url.hostname !== 'localhost') return url.origin;
  return `mailto:${ctx.repos.users.list().find((u) => !u.deleted_at)?.email ?? 'runlane@example.org'}`;
}

export async function sendPush(
  ctx: AppContext,
  fetcher: typeof fetch,
  lookup: Lookup,
  message: Message,
): Promise<void> {
  const devices = readDevices(ctx);
  if (devices.length === 0) return;
  const { id, publicKey } = vapidKeys(ctx);
  const privateKey = ctx.connections.getSecret(id, { actor: 'system', purpose: 'notify.send' });
  const vapidDetails = { subject: vapidSubject(ctx), publicKey, privateKey };
  const gone = new Set<string>();

  const send = async (device: Device) => {
    if (!(await isPushEndpoint(device.endpoint, lookup))) {
      throw new SendError('Die Adresse des Push-Dienstes ist nicht zulässig.', 'blocked_target');
    }
    const request = webpush.generateRequestDetails(
      { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
      JSON.stringify(message),
      { vapidDetails, TTL: 24 * 3600, urgency: 'high', contentEncoding: 'aes128gcm' },
    );
    const headers = Object.fromEntries(
      Object.entries(request.headers)
        // fetch sets the length itself.
        .filter(([name]) => name.toLowerCase() !== 'content-length')
        .map(([name, value]) => [name, String(value)]),
    );
    const status = await post(fetcher, request.endpoint, {
      headers,
      body: new Uint8Array(request.body!),
    });
    // The browser dropped this subscription (RFC 8030 section 7.3).
    if (status === 404 || status === 410) gone.add(device.endpoint);
    else if (status >= 300) {
      throw new SendError(`Der Push-Dienst meldet HTTP ${status}.`, statusCode(status));
    }
  };

  const results = await Promise.allSettled(devices.map(send));
  if (gone.size > 0) {
    writeDevices(
      ctx,
      readDevices(ctx).filter((d) => !gone.has(d.endpoint)),
    );
  }
  const rejected = results.filter((r) => r.status === 'rejected');
  // A transient failure wins: the retry then also reaches devices that were out of reach.
  const failed =
    rejected.find((r) => r.reason instanceof SendError && isTransient(r.reason.code)) ??
    rejected[0];
  if (failed) {
    throw failed.reason instanceof SendError
      ? failed.reason
      : new SendError('Die Push-Nachricht ließ sich nicht erstellen.', 'internal');
  }
}

/**
 * Connection problems and SMTP 4xx answers may pass; bad credentials, refused recipients or SMTP
 * 5xx answers do not (nodemailer error codes: https://nodemailer.com/smtp/#error-codes).
 */
function mailCode(code: unknown, responseCode: unknown): ErrorCode {
  if (typeof responseCode === 'number') {
    return responseCode >= 500 ? 'smtp_permanent' : 'smtp_temporary';
  }
  const network = ['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'ECONNREFUSED', 'EDNS', 'ETLS'];
  return typeof code === 'string' && network.includes(code) ? 'smtp_temporary' : 'smtp_permanent';
}

export async function sendMail(
  ctx: AppContext,
  email: NotifySettings['email'],
  message: Message,
): Promise<void> {
  if (!email.host || !email.from || !email.to) {
    throw new SendError('Server, Absender oder Empfänger fehlt.', 'not_configured');
  }
  const password = email.user ? readSecret(ctx, 'smtp', smtpTarget(email)) : null;
  const transport = nodemailer.createTransport({
    host: email.host,
    port: email.port,
    secure: email.security === 'tls',
    requireTLS: email.security === 'starttls',
    ignoreTLS: email.security === 'none',
    ...(email.user && password ? { auth: { user: email.user, pass: password } } : {}),
    connectionTimeout: TIMEOUT,
    greetingTimeout: TIMEOUT,
    socketTimeout: TIMEOUT,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  try {
    await transport.sendMail({
      from: email.from,
      to: email.to,
      subject: message.title,
      text: `${message.body}\n\n${ctx.config.publicUrl}${message.path}\n`,
    });
  } catch (error) {
    const { code, responseCode } = error as { code?: unknown; responseCode?: unknown };
    throw new SendError(
      `Der Mailversand ist fehlgeschlagen${typeof code === 'string' ? ` (${code})` : ''}.`,
      mailCode(code, responseCode),
    );
  } finally {
    transport.close();
  }
}
