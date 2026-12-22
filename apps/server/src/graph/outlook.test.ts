import { newId } from '@werkbank/db';
import { expect, test, vi } from 'vitest';
import { createTestApp, loginOwner } from '../testing/app.ts';

const sample = {
  id: 'mail-one',
  conversationId: 'conversation-one',
  changeKey: 'version-one',
  subject: 'Test source',
  receivedDateTime: '2026-03-01T10:00:00Z',
};
const payload = {
  recipient: 'sample@example.invalid',
  subject: 'Test subject',
  content: 'Test body',
};
const timing = { start: '2026-03-29T01:00:00Z', end: '2026-03-29T02:00:00Z' };
const event = {
  id: 'test-event',
  subject: 'Test calendar event',
  type: 'singleInstance',
  '@odata.etag': 'W/"v1"',
  isOrganizer: true,
  isAllDay: false,
  showAs: 'busy',
  attendees: [{ emailAddress: { address: 'test@example.invalid' } }],
  start: { dateTime: timing.start.slice(0, -1), timeZone: 'UTC' },
  end: { dateTime: timing.end.slice(0, -1), timeZone: 'UTC' },
};

async function install(fetcher: typeof fetch) {
  const app = await createTestApp({ WERKBANK_GRAPH_ENABLED: '1' }, undefined, fetcher);
  const cookies = await loginOwner(app);
  const ownerId = app.ctx.repos.users.list()[0]!.id;
  const grant = vi.spyOn(app.ctx.connections, 'graphAccessToken').mockResolvedValue('test-token');
  const add = (service: string, scopes: string[], owner_id = ownerId) =>
    app.ctx.repos.connections.create({
      type: 'microsoft_graph',
      name: 'Test account',
      scopes,
      status: 'ok',
      config: {
        service,
        owner_id,
        tenant_id: 'a2947cd0-a744-4eb6-938b-ee6afa47e283',
        user_id: 'fa9fa198-7cae-4017-abb3-30b03b46e7af',
        grant_revision: newId(),
      },
    });
  const post = (path: string, input: unknown, session = cookies) =>
    app.inject({
      method: 'POST',
      url: `/api/flows/outlook/${path}`,
      cookies: session,
      payload: JSON.stringify(input),
      headers: { 'content-type': 'application/json' },
    });
  const preview = (input: unknown) => post('preview', input);
  const approve = async (input: unknown) => {
    const response = await preview(input);
    expect(response.statusCode, response.body).toBe(200);
    return post('confirm', { id: response.json().id, input });
  };
  return { app, add, cookies, post, preview, approve, grant };
}

test('imports a selected source once; checks independent draft and send grants; binds the confirmed recipient', async () => {
  const fetcher = vi.fn<typeof fetch>(async (url, opts) => {
    const { pathname } = new URL(String(url));
    if (pathname === '/v1.0/me/mailFolders/inbox/messages')
      return Response.json({ value: [sample] });
    if (pathname === '/v1.0/me/messages/mail-one')
      return Response.json({ ...sample, bodyPreview: 'Test excerpt' });
    if (pathname === '/v1.0/me/messages' && opts?.method === 'POST')
      return Response.json({ id: 'draft-one' }, { status: 201 });
    if (pathname === '/v1.0/me/messages/draft-one')
      return Response.json({
        id: 'draft-one',
        changeKey: 'draft-version',
        isDraft: true,
        hasAttachments: false,
        subject: payload.subject,
        toRecipients: [{ emailAddress: { address: payload.recipient } }],
        ccRecipients: [],
        bccRecipients: [],
        body: { content: payload.content },
      });
    if (pathname === '/v1.0/me/sendMail') return new Response(null, { status: 202 });
    throw new Error('Unexpected mocked route');
  });
  const { app, add, approve, cookies, grant, post, preview } = await install(fetcher);
  try {
    const connection = add('mail', ['Mail.Read', 'Mail.ReadWrite']);
    const foreign = add('mail', ['Mail.Read'], newId());
    expect((await post('read', { connection: foreign.id, service: 'mail' })).statusCode).toBe(404);
    expect(
      (await post('read', { connection: connection.id, service: 'mail' }, {})).statusCode,
    ).toBe(401);
    const listed = await post('read', { connection: connection.id, service: 'mail' });
    expect(listed.json().items).toEqual([sample]);
    expect(listed.headers['cache-control']).toBe('no-store');
    const project = await app.inject({
      method: 'POST',
      url: '/api/projects',
      cookies,
      payload: { name: 'Outlook', slug: 'outlook' },
    });
    expect(project.statusCode).toBe(201);
    const imported = {
      connection: connection.id,
      action: 'import',
      message: sample.id,
      project: project.json().project.id,
    };
    const first = await approve(imported);
    expect(first.statusCode, first.body).toBe(200);
    expect((await approve(imported)).json()).toEqual(first.json());
    expect(app.ctx.repos.cards.list()).toHaveLength(1);
    expect(app.ctx.repos.runs.list()).toHaveLength(0);
    const draft = { connection: connection.id, action: 'draft', message: sample.id, ...payload };
    const reviewed = await preview(draft);
    expect(reviewed.statusCode, reviewed.body).toBe(200);
    expect(
      (
        await post('confirm', {
          id: reviewed.json().id,
          input: { ...draft, recipient: 'changed@example.invalid' },
        })
      ).statusCode,
    ).toBe(409);
    expect((await post('confirm', { id: reviewed.json().id, input: draft })).statusCode).toBe(409);
    expect((await approve(draft)).json()).toEqual({ state: 'draft', draft: 'draft-one' });
    const send = { connection: connection.id, action: 'send', draft: 'draft-one' };
    expect((await preview(send)).statusCode).toBe(403);
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/sendMail'))).toHaveLength(0);
    app.ctx.repos.connections.update(connection.id, {
      scopes: [...connection.scopes, 'Mail.Send'],
    });
    const restored = await post('read', { connection: connection.id, service: 'mail' });
    expect(restored.json().drafts).toEqual([{ id: 'draft-one', created: expect.any(String) }]);
    expect(restored.body).not.toContain(payload.recipient);
    const approved = await preview(send);
    expect(approved.statusCode, approved.body).toBe(200);
    const confirmation = { id: approved.json().id, input: send };
    expect((await post('confirm', confirmation)).json()).toEqual({ state: 'accepted' });
    expect((await post('confirm', confirmation)).statusCode).toBe(409);
    const sendCalls = fetcher.mock.calls.filter(([url]) => String(url).endsWith('/sendMail'));
    expect(sendCalls).toHaveLength(1);
    expect(JSON.parse(String(sendCalls[0]?.[1]?.body))).toEqual({
      message: {
        subject: payload.subject,
        body: { content: payload.content, contentType: 'Text' },
        toRecipients: [{ emailAddress: { address: payload.recipient } }],
      },
      saveToSentItems: true,
    });
    expect(grant).toHaveBeenCalledWith(connection.id, expect.anything(), ['Mail.Send']);
    expect(
      (await post('read', { connection: connection.id, service: 'mail' })).json().drafts,
    ).toEqual([]);
    expect((await preview(send)).statusCode).toBe(404);
  } finally {
    await app.close();
  }
}, 30_000);

test('previews conflicts, sends a stable transaction id, moves with ETag and rejects stale or recurring events', async () => {
  let current = event;
  const fetched = vi.fn<typeof fetch>(async (url, options) => {
    const { pathname } = new URL(String(url));
    if (pathname.endsWith('/calendarView')) return Response.json({ value: [event] });
    if (options?.method === 'POST') return Response.json({ id: event.id }, { status: 201 });
    if (options?.method === 'PATCH') return Response.json(current);
    if (options?.method === 'DELETE') return new Response(null, { status: 204 });
    return Response.json(current);
  });
  const { app, add, approve, post, preview } = await install(fetched);
  try {
    const connection = add('calendar', ['Calendars.Read']);
    const create = {
      connection: connection.id,
      action: 'create',
      subject: 'Test',
      attendees: ['test@example.invalid'],
      ...timing,
    };
    expect((await preview(create)).statusCode).toBe(403);
    app.ctx.repos.connections.update(connection.id, {
      scopes: ['Calendars.Read', 'Calendars.ReadWrite'],
    });
    const reviewed = await preview(create);
    expect(reviewed.statusCode, reviewed.body).toBe(200);
    expect(reviewed.json().conflicts).toEqual([{ ...timing, status: 'busy' }]);
    const confirm = { id: reviewed.json().id, input: create };
    expect((await post('confirm', confirm)).statusCode).toBe(200);
    expect((await post('confirm', confirm)).statusCode).toBe(409);
    const posted = fetched.mock.calls.find(([, opt]) => opt?.method === 'POST')?.[1];
    expect(JSON.parse(String(posted?.body))).toMatchObject({
      transactionId: expect.stringMatching(/^[a-f0-9]{64}$/),
      start: { timeZone: 'UTC' },
    });
    const move = {
      connection: connection.id,
      action: 'move',
      event: event.id,
      start: timing.end,
      end: '2026-03-29T03:00:00Z',
    };
    const firstMove = await preview(move);
    expect(firstMove.statusCode, firstMove.body).toBe(200);
    current = { ...event, '@odata.etag': 'W/"v2"' };
    expect((await post('confirm', { id: firstMove.json().id, input: move })).statusCode).toBe(409);
    expect(fetched.mock.calls.some(([, opt]) => opt?.method === 'PATCH')).toBe(false);
    expect((await approve(move)).statusCode).toBe(200);
    expect(
      new Headers(fetched.mock.calls.find(([, opt]) => opt?.method === 'PATCH')?.[1]?.headers).get(
        'if-match',
      ),
    ).toBe('W/"v2"');
    const cancel = { connection: connection.id, action: 'cancel', event: event.id };
    current = { ...event, type: 'occurrence' };
    expect((await preview(cancel)).statusCode).toBe(422);
    expect(fetched.mock.calls.some(([, opt]) => opt?.method === 'DELETE')).toBe(false);
    current = event;
    expect((await approve(cancel)).statusCode).toBe(200);
  } finally {
    await app.close();
  }
}, 30_000);

test('keeps an ambiguous calendar mutation locked across reconnect and different content', async () => {
  const fetched = vi.fn<typeof fetch>(async (_url, opt) =>
    opt?.method === 'POST' ? new Response(null, { status: 503 }) : Response.json({ value: [] }),
  );
  const { app, add, approve, post } = await install(fetched);
  try {
    const original = add('calendar', ['Calendars.Read', 'Calendars.ReadWrite']);
    const input = {
      connection: original.id,
      action: 'create',
      subject: 'Original',
      attendees: [],
      ...timing,
    };
    const unknown = await approve(input);
    expect(unknown.statusCode, unknown.body).toBe(409);
    expect(unknown.json().error.code).toBe('outlook.unknown');
    const reconnected = add('calendar', original.scopes);
    expect(
      (
        await post('read', { connection: reconnected.id, service: 'calendar', range: timing })
      ).json().pending,
    ).toBe(true);
    expect(
      (await approve({ ...input, subject: 'Edited title', connection: reconnected.id })).json()
        .error.code,
    ).toBe('outlook.unknown');
    expect(fetched.mock.calls.filter(([, opt]) => opt?.method === 'POST')).toHaveLength(1);
  } finally {
    await app.close();
  }
}, 30_000);
