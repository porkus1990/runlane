/** The Gmail tools against a fake API; no real mail is ever sent. */
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { describe, expect, test } from 'vitest';
import { loadManifest } from '@werkbank/plugin-sdk';
import { connectPlugin } from '@werkbank/plugin-sdk/testing';
import { createGmailClient } from './gmail.ts';
import { buildRaw } from './mime.ts';
import { gmailPlugin } from './tools.ts';

interface Call {
  url: URL;
  method: string;
  token: string;
  body: unknown;
}

function fake(answer: (call: Call) => Response) {
  const calls: Call[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const call = {
      url: new URL(String(url)),
      method: init?.method ?? 'GET',
      token: (init?.headers as Record<string, string>)['Authorization'] ?? '',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    return answer(call);
  }) as typeof fetch;
  return { calls, fetcher };
}

async function use(fetcher: typeof fetch, name: string, args: Record<string, unknown>) {
  const client = await connectPlugin(gmailPlugin(createGmailClient('token-1', undefined, fetcher)));
  const result = await client.callTool({ name, arguments: args });
  await client.close();
  return { isError: result.isError, text: (result.content as { text: string }[])[0]!.text };
}

const decode = (raw: string) => Buffer.from(raw, 'base64url').toString('utf8');
const mail = { to: ['max@example.org'], subject: 'Treffen verschoben – Grüße', body: 'Hallo\nMax' };

test('tools match the manifest', () => {
  const { manifest } = loadManifest(dirname(dirname(fileURLToPath(import.meta.url))), {
    builtin: true,
  });
  const tools = gmailPlugin(createGmailClient('t')).tools;
  expect(Object.fromEntries(tools.map((t) => [t.name, t.effect]))).toEqual(
    Object.fromEntries(Object.entries(manifest.tools).map(([name, t]) => [name, t.effect])),
  );
});

describe('mime', () => {
  test('encodes subject and body', () => {
    const message = decode(buildRaw({ ...mail, cc: ['a@example.org'] }));
    expect(message).toContain('To: max@example.org\r\nCc: a@example.org\r\n');
    const [head, body] = message.split('\r\n\r\n') as [string, string];
    const words = [...head.matchAll(/=\?UTF-8\?B\?([^?]+)\?=/g)];
    expect(words.map((w) => Buffer.from(w[1]!, 'base64').toString()).join('')).toBe(mail.subject);
    expect(Buffer.from(body, 'base64').toString()).toBe('Hallo\r\nMax');
    expect(Math.max(...message.split('\r\n').map((line) => line.length))).toBeLessThanOrEqual(84);
  });

  test('refuses header injection', () => {
    expect(() => buildRaw({ ...mail, subject: 'a\r\nBcc: x@example.org' })).toThrow();
  });
});

describe('tools', () => {
  test('search lists and reads the metadata', async () => {
    const { calls, fetcher } = fake(({ url }) =>
      url.pathname.endsWith('/messages')
        ? Response.json({ messages: [{ id: 'm1' }] })
        : Response.json({
            id: 'm1',
            threadId: 't1',
            snippet: 'Hi',
            payload: { headers: [{ name: 'Subject', value: 'Plan' }] },
          }),
    );
    const { text } = await use(fetcher, 'gmail.search', { query: 'from:max' });
    expect(JSON.parse(text)).toEqual([
      expect.objectContaining({ id: 'm1', thread_id: 't1', subject: 'Plan', snippet: 'Hi' }),
    ]);
    expect(calls[0]!.url.searchParams.get('q')).toBe('from:max');
    expect(calls[1]!.url.searchParams.get('format')).toBe('metadata');
    expect(calls[0]!.token).toBe('Bearer token-1');
  });

  test('draft and send post the message to their endpoints', async () => {
    const { calls, fetcher } = fake(() => Response.json({ id: 'x1' }));
    expect((await use(fetcher, 'gmail.create_draft', mail)).text).toBe('{"draft_id":"x1"}');
    expect((await use(fetcher, 'gmail.send', mail)).text).toBe('{"message_id":"x1"}');
    expect(calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([
      'POST /gmail/v1/users/me/drafts',
      'POST /gmail/v1/users/me/messages/send',
    ]);
    expect(decode((calls[1]!.body as { raw: string }).raw)).toContain('To: max@example.org');
  });

  test('sends one approved draft revision with its thread and exact visible content', async () => {
    const { calls, fetcher } = fake(({ url }) =>
      Response.json({ id: url.pathname.endsWith('/drafts') ? 'draft-1' : 'sent-1' }),
    );
    const reply = {
      ...mail,
      cc: ['copy@example.org'],
      bcc: ['blind@example.org'],
      thread_id: 'thread-1',
      in_reply_to: '<original@example.org>',
      references: ['<original@example.org>'],
    };
    expect(await use(fetcher, 'gmail.create_draft', reply)).toMatchObject({
      text: '{"draft_id":"draft-1"}',
    });
    expect(await use(fetcher, 'gmail.send', { ...reply, draft_id: 'draft-1' })).toMatchObject({
      text: '{"message_id":"sent-1"}',
    });
    expect(calls.map((call) => call.url.pathname)).toEqual([
      '/gmail/v1/users/me/drafts',
      '/gmail/v1/users/me/drafts/send',
    ]);
    expect(calls[1]!.body).toEqual({ id: 'draft-1', ...(calls[0]!.body as object) });
    const { message } = calls[1]!.body as { message: { raw: string; threadId: string } };
    expect(message.threadId).toBe('thread-1');
    expect(decode(message.raw)).toContain(
      'In-Reply-To: <original@example.org>\r\nReferences: <original@example.org>',
    );
  });

  test('a successful HTTP response without a message ID is an unconfirmed delivery', async () => {
    const { calls, fetcher } = fake(() => Response.json({}));
    expect(await use(fetcher, 'gmail.send', { ...mail, draft_id: 'draft-1' })).toMatchObject({
      isError: true,
      text: expect.stringContaining('Gmail delivery is unconfirmed'),
    });
    expect(calls).toHaveLength(1);
  });

  test('send refuses fields the preview would not show and bad addresses', async () => {
    const { calls, fetcher } = fake(() => Response.json({ id: 'x' }));
    for (const input of [
      { ...mail, from: 'boss@example.org' },
      { ...mail, to: ['x@y.de, z@y.de'] },
      { ...mail, draft_id: '../messages' },
      { ...mail, thread_id: 'thread-1' },
    ]) {
      expect((await use(fetcher, 'gmail.send', input)).isError).toBe(true);
    }
    expect(calls).toEqual([]);
  });

  test('an expired token is renewed once; errors are reported', async () => {
    const renew = Buffer.from(
      JSON.stringify({ urls: ['http://werkbank.test/api/plugin-token'], ticket: 'r' }),
    ).toString('base64url');
    const sent: string[] = [];
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes('werkbank.test')) return Response.json({ access_token: 'token-2' });
      sent.push((init!.headers as Record<string, string>)['Authorization']!);
      return sent.length === 1
        ? Response.json({ error: { message: 'expired' } }, { status: 401 })
        : Response.json({ id: 'ok' });
    }) as typeof fetch;
    await createGmailClient('token-1', renew, fetcher).request('/drafts', {});
    expect(sent).toEqual(['Bearer token-1', 'Bearer token-2']);

    const denied = fake(() => Response.json({ error: { message: 'nope' } }, { status: 403 }));
    const result = await use(denied.fetcher, 'gmail.send', mail);
    expect(result).toEqual({ isError: true, text: expect.stringContaining('403: nope') });
  });
});
