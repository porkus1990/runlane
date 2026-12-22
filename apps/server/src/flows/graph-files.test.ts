import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { createTestApp, loginOwner } from '../testing/app.ts';
import { readLinked, linkFor } from './links.ts';
import { extractDocument } from './word-reader.ts';

const guid = '17f38404-b8be-4bdb-bafb-ab11b4b7818d';
const site = 'sample.sharepoint.com';
const url = 'https://' + site + '/personal/docs';
const drive = 'b!selected';
const key = drive + ':object1';
const redirect = url + '/_layouts/download.aspx?ticket=transientSecret';
const auth = 'graph-fixture-token';
const doc = Buffer.from(
  'UEsDBBQAAAAIADyGll36SwCNpAAAAE0BAAARAAAAd29yZC9kb2N1bWVudC54bWx9UEsOgjAQvYrhAA5x4aJBTsDKeAEoQ9vYX9oxldtLAaNg4ubN7715makS6x1/GLR0eBptI0uXQhJ5BhC5RNPGo/Nop9nggmlpKoOA5ELvg+MYo7LCaDiV5RlMq2xRV4l1rh9z9BlCBqpvijRWkNOMc1eOHoNW9v7Fa6ZyQ4MND9at1Ok5LCq+d2twoP0WP+PC/VVclZB/JLB4weoM7yPh88D6BVBLAQIUAxQAAAAIADyGll36SwCNpAAAAE0BAAARAAAAAAAAAAAAAACAAQAAAAB3b3JkL2RvY3VtZW50LnhtbFBLBQYAAAAAAQABAD8AAADTAAAAAAA=',
  'base64',
);

async function fixture(service: 'drive' | 'sharepoint') {
  const change = {
    name: 'plan.md',
    eTag: '"e1"',
    parent: 'folder',
    denied: false,
    location: redirect,
    bytes: Buffer.from('Private text'),
    siteId: guid,
    mime: 'text/markdown',
    calls: [] as string[],
    inFlight: false,
  };
  const fetcher: typeof fetch = async (input, init) => {
    const path = String(input);
    change.calls.push(path);
    const headers = new Headers(init?.headers);
    if (path === redirect) {
      expect(headers.has('authorization')).toBe(false);
      expect(init?.redirect).toBe('error');
      if (change.inFlight) change.eTag = '"changed"';
      return new Response(Uint8Array.from(change.bytes));
    }
    expect(headers.get('authorization')).toBe('Bearer ' + auth);
    expect(init?.redirect).toBe('manual');
    if (change.denied) return new Response(null, { status: 403 });
    const base = 'https://graph.microsoft.com/v1.0';
    if (path.startsWith(base + (service === 'sharepoint' ? '/drives/' + drive : '/me/drive') + '?'))
      return Response.json({
        id: drive,
        webUrl: url,
        sharepointIds: { webId: guid, siteId: change.siteId },
      });
    const file = base + '/drives/' + drive + '/items/object1';
    if (path.startsWith(file + '?'))
      return Response.json({
        id: 'object1',
        name: change.name,
        eTag: change.eTag,
        size: change.bytes.length,
        parentReference: { driveId: drive, id: change.parent },
        webUrl: url + '/file?something=SHARESECRET',
        file: { mimeType: change.mime },
      });
    if (path === file + '/content') {
      expect(headers.get('if-match')).toBe(change.eTag);
      return new Response(null, { status: 302, headers: { location: change.location } });
    }
    throw new Error('unexpected path');
  };
  const dir = await mkdtemp(join(tmpdir(), 'runlane-graph-file-'));
  const app = await createTestApp(
    { WERKBANK_DATA: dir, WERKBANK_BACKUP: '0', WERKBANK_GRAPH_ENABLED: '1' },
    undefined,
    fetcher,
  );
  const cookies = await loginOwner(app);
  const post = async (path: string, payload: Record<string, unknown>, status = 200) => {
    const res = await app.inject({ method: 'POST', url: '/api/' + path, cookies, payload });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(status);
    for (const text of ['transientSecret', 'SHARESECRET', auth])
      expect(res.body).not.toContain(text);
    return res.json();
  };
  const project = (await post('projects', { slug: 'docs', name: 'Docs' }, 201)).project
    .id as string;
  const target = {
    service,
    user_id: guid,
    tenant_id: guid,
    client_id: guid,
    ...(service === 'sharepoint' && { site_id: [site, guid, guid].join(','), drive_id: drive }),
  };
  const connection = (
    await post('graph/connections', { name: 'docs', target, client_secret: 'fixture-only' }, 201)
  ).connection.id as string;
  const access = vi
    .spyOn(app.ctx.connections, 'graphAccessToken')
    .mockImplementation(async (id, _actor, scopes) => {
      expect(id).toBe(connection);
      expect(scopes).toEqual(service === 'sharepoint' ? ['Sites.Selected'] : ['Files.Read']);
      return auth;
    });
  const input = { connection, project, key };
  const preview = (status = 200) => post('flows/preview', input, status);
  const apply = (token: string, status = 200) => post('flows/import', { ...input, token }, status);
  const close = async () => {
    await app.close();
    await rm(dir, { recursive: true, force: true });
  };
  return { change, app, post, input, preview, apply, close, access };
}

test(
  'OneDrive re-reads one exact item and pins its version, even after a move or rename',
  { timeout: 30000 },
  async () => {
    const { change, app, preview, apply, close, post, input } = await fixture('drive');
    try {
      const first = await preview();
      expect(first.excerpt).toBe('Private text');
      await apply(first.token);
      const row = app.ctx.repos.cards.list()[0]!;
      expect(linkFor(app.ctx, row.id)?.graphFile).toMatchObject({ drive, item: 'object1' });
      const stored = JSON.stringify([row, app.ctx.repos.settings.list()]);
      for (const text of ['Private text', 'transientSecret', 'SHARESECRET', auth])
        expect(stored).not.toContain(text);
      change.name = 'new.md';
      change.parent = 'moved';
      const moved = await preview();
      expect(moved).toMatchObject({ fileChange: true, title: 'new.md' });
      change.eTag = '"e2"';
      await apply(moved.token, 409);
      await apply((await preview()).token);
      expect(app.ctx.repos.cards.list().map((c) => c.title)).toEqual(['new.md']);
      const run = app.ctx.repos.runs.create({
        card_id: row.id,
        status: 'running',
        attempt: 1,
        executor: 'fake',
        prompt: '',
      });
      const active = () => readLinked(app.ctx, run, 'agent:' + run.id);
      expect((await active()).text).toBe('Private text');
      await expect(readLinked(app.ctx, run, 'agent:other')).rejects.toMatchObject({
        statusCode: 403,
      });
      change.bytes = Buffer.from('changed text');
      await expect(active()).rejects.toMatchObject({ statusCode: 409 });
      change.denied = true;
      await expect(active()).rejects.toMatchObject({ statusCode: 403 });
      await post('graph/connections/' + input.connection + '/revoke', {});
      await expect(active()).rejects.toThrow();
    } finally {
      await close();
    }
  },
);
test(
  'SharePoint rejects neighbour drives, cross-site redirects, different site and concurrent revisions',
  { timeout: 30000 },
  async () => {
    const { change, post, input, preview, close, access } = await fixture('sharepoint');
    try {
      await post('flows/preview', { ...input, key: 'other:object1' }, 403);
      expect(access).not.toHaveBeenCalled();
      change.siteId = 'other';
      await preview(403);
      expect(change.calls).toHaveLength(1);
      change.siteId = guid;
      change.location = 'https://neighbour.sharepoint.com/other';
      await preview(403);
      expect(change.calls).not.toContain(change.location);
      change.location = redirect;
      change.inFlight = true;
      await preview(409);
      change.inFlight = false;
      change.name = 'unsafe.exe';
      await preview(422);
      change.name = 'plan.txt';
      change.mime = 'text/plain';
      change.bytes = Buffer.alloc(80001);
      await preview(422);
      change.bytes = Buffer.from('file');
      expect((await preview()).excerpt).toBe('file');
    } finally {
      await close();
    }
  },
);
test.runIf(process.platform === 'linux' && existsSync('/usr/bin/python3'))(
  'SharePoint extracts DOCX body and tables without following links',
  { timeout: 30000 },
  async () => {
    const { change, preview, apply, app, close } = await fixture('sharepoint');
    try {
      change.bytes = doc;
      change.name = 'test.docx';
      change.mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      const item = await preview();
      expect(item).toMatchObject({ word: true, excerpt: 'Title\nLeft\tRight' });
      await apply(item.token);
      expect(linkFor(app.ctx, app.ctx.repos.cards.list()[0]!.id)?.graphFile?.site).toBe(
        [site, guid, guid].join(','),
      );
      await expect(extractDocument(Buffer.from('invalid'))).rejects.toMatchObject({
        statusCode: 422,
      });
    } finally {
      await close();
    }
  },
);
