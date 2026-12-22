/**
 * The few calls of the Gmail API v1 that the tools need:
 * https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list
 * https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get
 * https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send
 * https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/create
 * https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/send
 */
import { createGoogleClient, type GoogleClient } from '@werkbank/plugin-sdk';

const BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
const HEADERS = ['From', 'To', 'Subject', 'Date'];

export type GmailClient = GoogleClient;

export function createGmailClient(
  token: string,
  renew?: string,
  fetcher: typeof fetch = fetch,
): GmailClient {
  return createGoogleClient({ service: 'Gmail', base: BASE, token, renew, fetcher });
}

interface MessageResource {
  id: string;
  threadId: string;
  snippet?: string;
  payload?: { headers?: { name: string; value: string }[] };
}

export async function search(client: GmailClient, query: string, max: number) {
  const list = await client.request<{ messages?: { id: string }[] }>(
    `/messages?${new URLSearchParams({ q: query, maxResults: String(max) })}`,
  );
  const params = new URLSearchParams({ format: 'metadata' });
  for (const name of HEADERS) params.append('metadataHeaders', name);
  return Promise.all(
    (list.messages ?? []).map(async ({ id }) => {
      const message = await client.request<MessageResource>(
        `/messages/${encodeURIComponent(id)}?${params}`,
      );
      const headers = message.payload?.headers ?? [];
      const header = (name: string) =>
        headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';
      return {
        id: message.id,
        thread_id: message.threadId,
        from: header('From'),
        to: header('To'),
        subject: header('Subject'),
        date: header('Date'),
        snippet: message.snippet ?? '',
      };
    }),
  );
}
